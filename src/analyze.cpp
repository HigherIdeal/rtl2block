// slang으로 폴더를 분석해 계층, 포트, 연결, 레지스터 정보를 JSON으로 만든다.
//
// 같은 정의 + 같은 파라미터의 모듈은 한 번만 분석한다. 인스턴스가 수십만 개여도
// 실제로 방문하는 것은 서로 다른 모듈뿐이고, 누적 값은 곱셈으로 구한다.
#include "analyze.h"

#include <algorithm>
#include <chrono>
#include <deque>
#include <filesystem>
#include <functional>
#include <numeric>
#include <set>
#include <unordered_map>

#include "slang/ast/ASTVisitor.h"
#include "slang/ast/Compilation.h"
#include "slang/ast/EvalContext.h"
#include "slang/ast/ValuePath.h"
#include "slang/diagnostics/DiagnosticEngine.h"
#include "slang/driver/Driver.h"
#include "slang/syntax/AllSyntax.h"
#include "slang/syntax/SyntaxTree.h"
#include "slang/text/SourceManager.h"

namespace fs = std::filesystem;
using namespace slang;
using namespace slang::ast;

std::string jsonStr(std::string_view s) {
    static const char* hex = "0123456789abcdef";
    std::string o = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += char(c); }
        else if (c == '\n') o += "\\n";
        else if (c == '\t') o += "\\t";
        else if (c < 0x20) { o += "\\u00"; o += hex[c >> 4]; o += hex[c & 15]; }
        else o += char(c);
    }
    return o + "\"";
}

namespace {

std::string u8(const fs::path& p) {
    auto s = p.generic_u8string();
    return {reinterpret_cast<const char*>(s.data()), s.size()};
}

struct Port {
    std::string name;
    char dir = '?';  // i, o, b(inout), f(interface), ?(모름)
    uint64_t width = 1;
    std::string type;                                       // struct/interface 이름
    std::vector<std::pair<std::string, uint64_t>> fields;  // struct 필드
    char role = 0;                                          // c: clock, r: reset
};

struct Conn {
    int port;
    int net;
};

struct Inst {
    std::string name;
    int mod;
    int line = 0;
    std::vector<Conn> conns;
};

struct Net {
    std::string name;
    uint64_t width = 1;
    bool logicDrives = false;
    bool logicUses = false;
    char role = 0;
};

struct Reg {
    std::string name;
    uint64_t bits = 0;
    char kind = 'f';  // f: FF, m: 메모리 배열, l: 래치
    std::string clock, edge, reset, resetName;
};

struct Module {
    std::string name, key;
    char kind = 'm';  // m: module, b: blackbox
    std::vector<std::pair<std::string, std::string>> params;
    std::string file;
    size_t line = 0;
    std::vector<Port> ports;
    std::vector<Inst> insts;
    std::vector<Net> nets;
    std::vector<int> portNet;  // 포트 i의 내부 net (-1: 없음)
    std::vector<Reg> regs;
    uint64_t ff = 0, mem = 0, latch = 0;
    uint64_t totFf = 0, totMem = 0, totLatch = 0, totInst = 0;
    int depth = 0;
    uint64_t uses = 0;  // 선택한 top 아래 인스턴스 수
};

struct EdgeInfo {
    const Expression* expr;
    bool pos;
};

void collectEdges(const TimingControl& t, std::vector<EdgeInfo>& out) {
    if (t.kind == TimingControlKind::SignalEvent) {
        auto& s = t.as<SignalEventControl>();
        if (s.edge != EdgeKind::None)
            out.push_back({&s.expr, s.edge != EdgeKind::NegEdge});
    }
    else if (t.kind == TimingControlKind::EventList) {
        for (auto e : t.as<EventListControl>().events)
            collectEdges(*e, out);
    }
}

bool looksReset(std::string s) {
    for (auto& c : s) c = char(tolower(c));
    return s.find("rst") != s.npos || s.find("reset") != s.npos || s.find("clr") != s.npos ||
           s.find("clear") != s.npos;
}

std::string shortValue(const ConstantValue& v) {
    auto s = v.toString();
    return s.size() > 80 ? s.substr(0, 77) + "..." : s;
}

std::string hashOf(const std::string& s) {
    return std::to_string(std::hash<std::string>{}(s)) + ":" + std::to_string(s.size());
}

class Analyzer {
public:
    explicit Analyzer(const SourceManager& sm, const fs::path& root) : sm(sm), root(root) {}

    std::deque<Module> mods;

    int moduleFor(const InstanceSymbol& inst) {
        auto& body = inst.body;
        std::string key{body.getDefinition().name};
        key += keyParams(body);
        // 인터페이스 포트는 연결된 인터페이스의 파라미터에 따라 폭이 달라진다.
        for (auto p : body.getPortList()) {
            if (p->kind != SymbolKind::InterfacePort) continue;
            auto conn = p->as<InterfacePortSymbol>().getConnection().first;
            while (conn && conn->kind == SymbolKind::InstanceArray &&
                   !conn->as<InstanceArraySymbol>().elements.empty())
                conn = conn->as<InstanceArraySymbol>().elements[0];
            if (conn && conn->kind == SymbolKind::Instance) {
                auto& ib = conn->as<InstanceSymbol>().body;
                key += "|" + std::string(ib.getDefinition().name) + keyParams(ib);
            }
        }
        // defparam/bind로 내부가 바뀐 인스턴스는 따로 취급한다.
        if (body.hierarchyOverrideNode)
            key += "@" + std::to_string(reinterpret_cast<uintptr_t>(body.hierarchyOverrideNode));

        if (auto it = byKey.find(key); it != byKey.end()) return it->second;
        int id = int(mods.size());
        byKey.emplace(key, id);
        mods.emplace_back();
        mods[id].key = key;
        build(id, body);
        return id;
    }

private:
    const SourceManager& sm;
    fs::path root;
    std::unordered_map<std::string, int> byKey;
    std::unordered_map<std::string, int> blackboxes;

    static std::string keyParams(const InstanceBodySymbol& body) {
        std::string k;
        for (auto p : body.getParameters()) {
            k += '#';
            if (p->symbol.kind == SymbolKind::Parameter) {
                // 큰 테이블 파라미터는 해시로 줄인다.
                auto s = p->symbol.as<ParameterSymbol>().getValue().toString();
                k += s.size() > 64 ? hashOf(s) : s;
            }
            else if (p->symbol.kind == SymbolKind::TypeParameter) {
                auto& t = p->symbol.as<TypeParameterSymbol>().getTypeAlias();
                k += t.getCanonicalType().toString() + ":" + std::to_string(t.getBitstreamWidth());
            }
        }
        return k;
    }

    void setLoc(Module& m, SourceLocation loc) {
        if (!loc) return;
        loc = sm.getFullyOriginalLoc(loc);
        m.line = sm.getLineNumber(loc);
        std::error_code ec;
        auto full = sm.getFullPath(loc.buffer());
        auto rel = fs::relative(full, root, ec);
        m.file = u8(ec || rel.empty() ? full : rel);
    }

    static uint64_t widthOf(const Type& t) {
        if (t.isError()) return 1;
        return std::max<uint64_t>(1, t.getBitstreamWidth());
    }

    static void describeType(Port& p, const Type& t) {
        p.width = widthOf(t);
        if (!t.isStruct()) return;
        p.type = t.isAlias() ? std::string(t.name) : "struct";
        for (auto& f : t.getCanonicalType().as<Scope>().membersOfType<FieldSymbol>())
            p.fields.push_back({std::string(f.name), widthOf(f.getType())});
    }

    // 모듈 하나를 분석하는 동안의 상태
    struct Ctx {
        int id;
        const InstanceBodySymbol& body;
        std::unordered_map<const Symbol*, int> netOf;
        std::vector<int> alias;  // assign a = b 로 이어진 net 묶음 (union-find)
        std::unordered_map<const Symbol*, size_t> regOf;
        std::unordered_map<const Symbol*, std::vector<std::pair<uint64_t, uint64_t>>> regBits;
        std::set<int> clockNets, resetNets;
        Ctx(int id, const InstanceBodySymbol& b) : id(id), body(b) {}
    };

    int find(Ctx& c, int n) {
        while (c.alias[n] != n) n = c.alias[n] = c.alias[c.alias[n]];
        return n;
    }

    // 모듈 본문 기준의 상대 이름 (generate 블록 이름 포함)
    static std::string scopedName(const Symbol& s, const Scope& body) {
        std::string name{s.name};
        const Scope* sc = s.getParentScope();
        while (sc && sc != &body) {
            auto& sym = sc->asSymbol();
            if (sym.kind == SymbolKind::GenerateBlock) {
                auto& g = sym.as<GenerateBlockSymbol>();
                if (auto idx = g.getArrayIndex()) {
                    auto parent = sym.getParentScope();
                    std::string arr = parent ? std::string(parent->asSymbol().name) : "";
                    if (arr.empty() && parent &&
                        parent->asSymbol().kind == SymbolKind::GenerateBlockArray)
                        arr = parent->asSymbol().as<GenerateBlockArraySymbol>().getExternalName();
                    name = arr + "[" + idx->toString(LiteralBase::Decimal, false) + "]." + name;
                    sc = parent ? sym.getParentScope()->asSymbol().getParentScope() : nullptr;
                    continue;
                }
                if (!g.isUnnamed) name = std::string(sym.name) + "." + name;
            }
            else if (sym.kind == SymbolKind::InstanceArray) {
                // 배열 원소는 이름이 비어 있을 수 있다. elemName()에서 처리한다.
            }
            else if (sym.kind == SymbolKind::InstanceBody || sym.kind == SymbolKind::CompilationUnit) {
                break;
            }
            sc = sym.getParentScope();
        }
        return name;
    }

    int netFor(Ctx& c, const Symbol* s) {
        // 인터페이스 내부 신호는 그 인터페이스 전체를 한 묶음으로 본다.
        if (auto sc = s->getParentScope()) {
            const Symbol* p = &sc->asSymbol();
            if (p->kind == SymbolKind::Modport && p->getParentScope())
                p = &p->getParentScope()->asSymbol();
            if (p->kind == SymbolKind::InstanceBody) {
                auto& b = p->as<InstanceBodySymbol>();
                if (&b != &c.body && b.parentInstance && b.parentInstance->isInterface())
                    s = b.parentInstance;
            }
        }
        if (auto it = c.netOf.find(s); it != c.netOf.end()) return find(c, it->second);
        Net n;
        n.name = scopedName(*s, c.body);
        if (s->kind == SymbolKind::Instance)
            n.name = instName(s->as<InstanceSymbol>(), c.body);
        if (auto v = s->as_if<ValueSymbol>()) n.width = widthOf(v->getType());
        auto& m = mods[c.id];
        int id = int(m.nets.size());
        m.nets.push_back(std::move(n));
        c.alias.push_back(id);
        c.netOf.emplace(s, id);
        return id;
    }

    static bool isSignal(const Symbol& s) {
        return s.kind == SymbolKind::Net || s.kind == SymbolKind::Variable ||
               s.kind == SymbolKind::ModportPort;
    }

    static bool isLocalVar(const Symbol& s) {
        auto sc = s.getParentScope();
        return sc && (sc->asSymbol().kind == SymbolKind::StatementBlock ||
                      sc->asSymbol().kind == SymbolKind::Subroutine);
    }

    std::vector<int> netsIn(Ctx& c, const Expression& e) {
        std::vector<int> out;
        e.visitSymbolReferences([&](const Expression&, const Symbol& s) {
            if (!isSignal(s) || isLocalVar(s)) return;
            int n = netFor(c, &s);
            if (std::find(out.begin(), out.end(), n) == out.end()) out.push_back(n);
        });
        return out;
    }

    static const Expression& strip(const Expression& e) {
        const Expression* p = &e;
        while (p->kind == ExpressionKind::Conversion) p = &p->as<ConversionExpression>().operand();
        return *p;
    }

    static std::string instName(const InstanceSymbol& i, const Scope& body) {
        std::string n = scopedName(i, body);
        if (!i.arrayPath.empty()) {
            if (auto sc = i.getParentScope(); i.name.empty() && sc) n = std::string(i.getArrayName()) + n;
            for (auto x : i.arrayPath) n += "[" + std::to_string(x) + "]";
        }
        return n;
    }

    int addPort(std::vector<Port>& ports, std::unordered_map<const Symbol*, int>* map,
                const Symbol& s) {
        Port p;
        p.name = std::string(s.name);
        if (s.kind == SymbolKind::Port || s.kind == SymbolKind::MultiPort) {
            auto dir = s.kind == SymbolKind::Port ? s.as<PortSymbol>().direction
                                                  : s.as<MultiPortSymbol>().direction;
            auto& t = s.kind == SymbolKind::Port ? s.as<PortSymbol>().getType()
                                                 : s.as<MultiPortSymbol>().getType();
            p.dir = dir == ArgumentDirection::In ? 'i' : dir == ArgumentDirection::Out ? 'o' : 'b';
            describeType(p, t);
        }
        else if (s.kind == SymbolKind::InterfacePort) {
            auto& ip = s.as<InterfacePortSymbol>();
            p.dir = 'f';
            p.type = ip.interfaceDef ? std::string(ip.interfaceDef->name) : "interface";
            if (!ip.modport.empty()) p.type += "." + std::string(ip.modport);
        }
        else return -1;
        ports.push_back(std::move(p));
        int id = int(ports.size()) - 1;
        if (map) map->emplace(&s, id);
        return id;
    }

    void build(int id, const InstanceBodySymbol& body) {
        {
            auto& m = mods[id];
            m.name = std::string(body.getDefinition().name);
            setLoc(m, body.getDefinition().location);
            for (auto p : body.getParameters()) {
                if (p->isLocalParam()) continue;
                if (p->symbol.kind == SymbolKind::Parameter)
                    m.params.push_back({std::string(p->symbol.name),
                                        shortValue(p->symbol.as<ParameterSymbol>().getValue())});
                else if (p->symbol.kind == SymbolKind::TypeParameter)
                    m.params.push_back(
                        {std::string(p->symbol.name),
                         p->symbol.as<TypeParameterSymbol>().getTypeAlias().toString()});
            }
        }
        Ctx c(id, body);
        std::unordered_map<const Symbol*, int> portIdx;
        for (auto p : body.getPortList()) {
            int i = addPort(mods[id].ports, &portIdx, *p);
            if (i < 0) continue;
            int net = -1;
            if (p->kind == SymbolKind::Port) {
                auto& ps = p->as<PortSymbol>();
                if (ps.internalSymbol && isSignal(*ps.internalSymbol))
                    net = netFor(c, ps.internalSymbol);
                else if (auto e = ps.getInternalExpr()) {
                    auto ns = netsIn(c, *e);
                    if (!ns.empty()) net = ns[0];
                }
            }
            else if (p->kind == SymbolKind::InterfacePort) {
                net = netFor(c, p);
                // 본문에서는 연결된 실제 인터페이스 심볼로 참조된다.
                if (auto conn = p->as<InterfacePortSymbol>().getConnection().first)
                    c.netOf.emplace(conn, net);
            }
            mods[id].portNet.push_back(net);
        }
        // assign a = b 묶음을 먼저 만들어야 연결이 끊겨 보이지 않는다.
        scanAliases(c, body);
        scan(c, body);
        finish(c);
    }

    void scanAliases(Ctx& c, const Scope& scope) {
        for (auto& s : scope.members()) {
            if (s.kind == SymbolKind::GenerateBlock) {
                if (!s.as<GenerateBlockSymbol>().isUninstantiated)
                    scanAliases(c, s.as<GenerateBlockSymbol>());
            }
            else if (s.kind == SymbolKind::GenerateBlockArray)
                scanAliases(c, s.as<GenerateBlockArraySymbol>());
            else if (s.kind == SymbolKind::ContinuousAssign) {
                auto& e = s.as<ContinuousAssignSymbol>().getAssignment();
                if (auto pr = aliasPair(e)) join(c, netFor(c, pr->first), netFor(c, pr->second));
            }
        }
    }

    static std::optional<std::pair<const Symbol*, const Symbol*>> aliasPair(const Expression& e) {
        if (e.kind != ExpressionKind::Assignment) return {};
        auto& l = e.as<AssignmentExpression>().left();
        auto& r = strip(e.as<AssignmentExpression>().right());
        if (l.kind != ExpressionKind::NamedValue || r.kind != ExpressionKind::NamedValue) return {};
        auto &ls = l.as<NamedValueExpression>().symbol, &rs = r.as<NamedValueExpression>().symbol;
        if (!isSignal(ls) || !isSignal(rs) || widthOf(ls.getType()) != widthOf(rs.getType()))
            return {};
        return std::pair<const Symbol*, const Symbol*>{&ls, &rs};
    }

    void join(Ctx& c, int a, int b) {
        a = find(c, a);
        b = find(c, b);
        if (a != b) c.alias[std::max(a, b)] = std::min(a, b);  // 포트 net의 번호가 가장 작다
    }

    void scan(Ctx& c, const Scope& scope) {
        for (auto& s : scope.members()) {
            switch (s.kind) {
                case SymbolKind::Instance: addInstance(c, s.as<InstanceSymbol>()); break;
                case SymbolKind::InstanceArray: scan(c, s.as<InstanceArraySymbol>()); break;
                case SymbolKind::GenerateBlock:
                    if (!s.as<GenerateBlockSymbol>().isUninstantiated)
                        scan(c, s.as<GenerateBlockSymbol>());
                    break;
                case SymbolKind::GenerateBlockArray:
                    scan(c, s.as<GenerateBlockArraySymbol>());
                    break;
                case SymbolKind::UninstantiatedDef:
                    if (!s.as<UninstantiatedDefSymbol>().isChecker())
                        addBlackbox(c, s.as<UninstantiatedDefSymbol>());
                    break;
                case SymbolKind::ContinuousAssign: {
                    auto& e = s.as<ContinuousAssignSymbol>().getAssignment();
                    if (!aliasPair(e)) markLogic(c, e);
                    break;
                }
                case SymbolKind::PrimitiveInstance: {
                    bool first = true;
                    for (auto e : s.as<PrimitiveInstanceSymbol>().getPortConnections()) {
                        if (e) {
                            auto& x = e->kind == ExpressionKind::Assignment
                                          ? e->as<AssignmentExpression>().left() : *e;
                            for (int n : netsIn(c, x))
                                (first ? mods[c.id].nets[n].logicDrives
                                       : mods[c.id].nets[n].logicUses) = true;
                        }
                        first = false;
                    }
                    break;
                }
                case SymbolKind::ProceduralBlock: addProcess(c, s.as<ProceduralBlockSymbol>()); break;
                case SymbolKind::Net:
                case SymbolKind::Variable:
                    // wire w = 식;
                    if (auto init = s.as<ValueSymbol>().getInitializer();
                        init && s.kind == SymbolKind::Net) {
                        auto& r = strip(*init);
                        int n = netFor(c, &s);
                        if (r.kind == ExpressionKind::NamedValue &&
                            isSignal(r.as<NamedValueExpression>().symbol) &&
                            widthOf(r.as<NamedValueExpression>().symbol.getType()) ==
                                widthOf(s.as<ValueSymbol>().getType()))
                            join(c, n, netFor(c, &r.as<NamedValueExpression>().symbol));
                        else {
                            mods[c.id].nets[n].logicDrives = true;
                            for (int u : netsIn(c, *init)) mods[c.id].nets[u].logicUses = true;
                        }
                    }
                    break;
                default: break;
            }
        }
    }

    void markLogic(Ctx& c, const Expression& e) {
        auto v = makeVisitor([&](auto& self, const AssignmentExpression& a) {
            for (int n : netsIn(c, a.left())) mods[c.id].nets[n].logicDrives = true;
            for (int n : netsIn(c, a.right())) mods[c.id].nets[n].logicUses = true;
            a.right().visit(self);
        });
        e.visit(v);
    }

    void addInstance(Ctx& c, const InstanceSymbol& inst) {
        if (inst.isInterface()) {
            netFor(c, &inst);
            return;
        }
        if (!inst.isModule()) return;
        int child = moduleFor(inst);
        Inst out;
        out.name = instName(inst, c.body);
        out.mod = child;
        out.line = int(sm.getLineNumber(sm.getFullyOriginalLoc(inst.location)));
        std::unordered_map<std::string_view, int> idx;
        for (size_t i = 0; i < mods[child].ports.size(); i++) idx.emplace(mods[child].ports[i].name, int(i));
        for (auto pc : inst.getPortConnections()) {
            auto it = idx.find(pc->port.name);
            if (it == idx.end()) continue;
            if (pc->port.kind == SymbolKind::InterfacePort) {
                const Symbol* s = pc->getIfaceConn().first;
                while (s && s->kind == SymbolKind::InstanceArray &&
                       !s->as<InstanceArraySymbol>().elements.empty())
                    s = s->as<InstanceArraySymbol>().elements[0];
                if (s) out.conns.push_back({it->second, netFor(c, s)});
                continue;
            }
            auto e = pc->getExpression();
            if (!e) continue;
            // 출력 포트 연결은 "연결식 = 포트" 형태의 대입으로 표현된다.
            auto& x = e->kind == ExpressionKind::Assignment ? e->as<AssignmentExpression>().left() : *e;
            for (int n : netsIn(c, x)) out.conns.push_back({it->second, n});
        }
        mods[c.id].insts.push_back(std::move(out));
    }

    void addBlackbox(Ctx& c, const UninstantiatedDefSymbol& u) {
        std::string def{u.definitionName};
        auto [it, fresh] = blackboxes.try_emplace(def, int(mods.size()));
        if (fresh) {
            mods.emplace_back();
            mods.back().name = def;
            mods.back().kind = 'b';
        }
        int id = it->second;
        Inst out;
        out.name = scopedName(u, c.body);
        out.mod = id;
        out.line = int(sm.getLineNumber(sm.getFullyOriginalLoc(u.location)));
        auto names = u.getPortNames();
        auto conns = u.getPortConnections();
        for (size_t i = 0; i < conns.size(); i++) {
            std::string pn = i < names.size() ? std::string(names[i]) : "";
            if (pn.empty()) pn = "p" + std::to_string(i);
            auto& ports = mods[id].ports;
            int pi = -1;
            for (size_t k = 0; k < ports.size(); k++)
                if (ports[k].name == pn) pi = int(k);
            if (pi < 0) {
                pi = int(ports.size());
                Port p;
                p.name = pn;
                ports.push_back(p);
                mods[id].portNet.push_back(-1);
            }
            if (!conns[i] || conns[i]->kind != AssertionExprKind::Simple) continue;
            auto& e = conns[i]->as<SimpleAssertionExpr>().expr;
            if (e.bad()) continue;
            mods[id].ports[pi].width = std::max(mods[id].ports[pi].width, widthOf(*e.type));
            for (int n : netsIn(c, e)) out.conns.push_back({pi, n});
        }
        mods[c.id].insts.push_back(std::move(out));
    }

    void addProcess(Ctx& c, const ProceduralBlockSymbol& pb) {
        if (pb.isFromAssertion) return;
        auto kind = pb.procedureKind;
        if (kind == ProceduralBlockKind::Initial || kind == ProceduralBlockKind::Final) return;
        const Statement* st = &pb.getBody();
        if (st->bad()) return;

        std::vector<EdgeInfo> edges;
        if (st->kind == StatementKind::Timed) {
            collectEdges(st->as<TimedStatement>().timing, edges);
            st = &st->as<TimedStatement>().stmt;
        }
        bool isFf = !edges.empty() &&
                    (kind == ProceduralBlockKind::AlwaysFF || kind == ProceduralBlockKind::Always);
        bool isLatch = kind == ProceduralBlockKind::AlwaysLatch;

        // 조건문, 우변 등에서 읽는 신호를 로직 사용으로 표시한다.
        auto use = makeVisitor(
            [&](auto& self, const AssignmentExpression& a) {
                for (int n : netsIn(c, a.left())) mods[c.id].nets[n].logicDrives = true;
                a.right().visit(self);
            },
            [&](auto&, const NamedValueExpression& e) {
                if (isSignal(e.symbol) && !isLocalVar(e.symbol))
                    mods[c.id].nets[netFor(c, &e.symbol)].logicUses = true;
            },
            [&](auto&, const HierarchicalValueExpression& e) {
                if (isSignal(e.symbol)) mods[c.id].nets[netFor(c, &e.symbol)].logicUses = true;
            });
        st->visit(use);
        if (!isFf && !isLatch) return;

        Reg proto;
        proto.kind = isLatch ? 'l' : 'f';
        if (isFf) describeClock(c, *st, edges, proto);

        EvalContext ec(ASTContext(*pb.getParentScope(), LookupLocation::max));
        auto grab = makeVisitor([&](auto&, const AssignmentExpression& a) {
            // always @(posedge)의 블로킹 대입은 임시 변수로 보고 세지 않는다.
            if (isFf && !a.isNonBlocking() && kind != ProceduralBlockKind::AlwaysFF) return;
            ValuePath::visitPaths(
                a.left(), ec, [&](const ValuePath& p) { addReg(c, p, proto); }, true);
        });
        st->visit(grab);
    }

    void addReg(Ctx& c, const ValuePath& p, const Reg& proto) {
        auto root = p.rootSymbol();
        if (!root || !isSignal(*root) || isLocalVar(*root)) return;
        auto& m = mods[c.id];
        auto [it, fresh] = c.regOf.try_emplace(root, m.regs.size());
        if (fresh) {
            Reg r = proto;
            r.name = scopedName(*root, c.body);
            if (r.kind == 'f' && root->getType().isUnpackedArray()) r.kind = 'm';
            m.regs.push_back(std::move(r));
        }
        // 일부 비트만 대입하는 경우 대입된 비트만 센다. 동적 인덱스는 정적인 부분까지 전체로 본다.
        std::pair<uint64_t, uint64_t> b{0, widthOf(root->getType()) - 1};
        if (p.lsp && root->getType().isFixedSize()) b = p.lspBounds;
        if (b.first > b.second) std::swap(b.first, b.second);
        auto& v = c.regBits[root];
        if (std::find(v.begin(), v.end(), b) == v.end()) v.push_back(b);
    }

    void describeClock(Ctx& c, const Statement& body, const std::vector<EdgeInfo>& edges, Reg& r) {
        // 첫 if 조건에 쓰인 신호가 이벤트 목록에 있으면 비동기 리셋이다.
        const Statement* s = &body;
        while (true) {
            if (s->kind == StatementKind::Block) s = &s->as<BlockStatement>().body;
            else if (s->kind == StatementKind::List && !s->as<StatementList>().list.empty()) {
                const Statement* next = nullptr;
                for (auto x : s->as<StatementList>().list)
                    if (x->kind == StatementKind::Conditional) { next = x; break; }
                if (!next) next = s->as<StatementList>().list[0];
                s = next;
            }
            else break;
        }
        std::vector<const Symbol*> cond;
        if (s->kind == StatementKind::Conditional)
            for (auto& x : s->as<ConditionalStatement>().conditions)
                x.expr->visitSymbolReferences(
                    [&](const Expression&, const Symbol& y) { cond.push_back(&y); });
        auto inCond = [&](const Symbol* y) {
            return y && std::find(cond.begin(), cond.end(), y) != cond.end();
        };
        const EdgeInfo* clk = nullptr;
        r.reset = "none";
        for (auto& e : edges) {
            auto sym = e.expr->getSymbolReference();
            if (edges.size() > 1 && inCond(sym)) {
                r.reset = "async";
                r.resetName = std::string(sym->name);
                if (isSignal(*sym)) c.resetNets.insert(netFor(c, sym));
            }
            else if (!clk) clk = &e;
        }
        if (!clk) clk = &edges[0];
        r.edge = clk->pos ? "posedge" : "negedge";
        if (auto sym = clk->expr->getSymbolReference()) {
            r.clock = scopedName(*sym, c.body);
            if (isSignal(*sym)) c.clockNets.insert(netFor(c, sym));
        }
        if (r.reset == "none")
            for (auto y : cond)
                if (looksReset(std::string(y->name))) {
                    r.reset = "sync";
                    r.resetName = std::string(y->name);
                    break;
                }
    }

    void finish(Ctx& c) {
        auto& m = mods[c.id];
        // 레지스터 비트 수: 대입된 비트 구간의 합집합
        for (auto& [sym, idx] : c.regOf) {
            auto& v = c.regBits[sym];
            std::sort(v.begin(), v.end());
            uint64_t bits = 0, end = 0;
            bool any = false;
            for (auto [lo, hi] : v) {
                if (any && lo <= end) lo = end + 1;
                if (any && hi <= end) continue;
                bits += hi - lo + 1;
                end = hi;
                any = true;
            }
            auto& r = m.regs[idx];
            r.bits = bits;
            (r.kind == 'f' ? m.ff : r.kind == 'm' ? m.mem : m.latch) += bits;
        }
        std::sort(m.regs.begin(), m.regs.end(),
                  [](auto& a, auto& b) { return a.bits != b.bits ? a.bits > b.bits : a.name < b.name; });

        // 별칭으로 묶인 net 정리
        std::vector<int> remap(m.nets.size(), -1);
        std::vector<Net> nets;
        for (size_t i = 0; i < m.nets.size(); i++) {
            int r = find(c, int(i));
            if (remap[r] < 0) {
                remap[r] = int(nets.size());
                nets.push_back(m.nets[r]);
            }
            remap[i] = remap[r];
            auto& n = nets[remap[r]];
            n.logicDrives |= m.nets[i].logicDrives;
            n.logicUses |= m.nets[i].logicUses;
        }
        m.nets = std::move(nets);
        for (auto& n : m.portNet) if (n >= 0) n = remap[n];
        for (auto& i : m.insts) for (auto& x : i.conns) x.net = remap[x.net];
        for (int n : c.clockNets) m.nets[remap[n]].role = 'c';
        for (int n : c.resetNets)
            if (!m.nets[remap[n]].role) m.nets[remap[n]].role = 'r';

        // 하위 모듈의 clock/reset 포트에 이어진 net도 clock/reset이다.
        for (auto& i : m.insts)
            for (auto& x : i.conns)
                if (char r = mods[i.mod].ports[x.port].role)
                    if (m.nets[x.net].width == 1 && !m.nets[x.net].role) m.nets[x.net].role = r;
        for (size_t i = 0; i < m.ports.size(); i++)
            if (m.portNet[i] >= 0) m.ports[i].role = m.nets[m.portNet[i]].role;

        inferBlackboxDirs(m);

        std::sort(m.insts.begin(), m.insts.end(), [](auto& a, auto& b) { return a.name < b.name; });
        m.totFf = m.ff; m.totMem = m.mem; m.totLatch = m.latch;
        for (auto& i : m.insts) {
            auto& k = mods[i.mod];
            m.totFf += k.totFf; m.totMem += k.totMem; m.totLatch += k.totLatch;
            m.totInst += 1 + k.totInst;
            m.depth = std::max(m.depth, k.depth + 1);
        }
    }

    // 정의가 없는 모듈의 포트 방향: 다른 곳에서 구동되는 net이면 입력, 아니면 출력으로 추정
    void inferBlackboxDirs(Module& m) {
        std::vector<char> driven(m.nets.size());
        for (size_t i = 0; i < m.nets.size(); i++) driven[i] = m.nets[i].logicDrives;
        for (size_t i = 0; i < m.ports.size(); i++)
            if (m.portNet[i] >= 0 && m.ports[i].dir != 'o') driven[m.portNet[i]] = 1;
        for (auto& i : m.insts)
            for (auto& x : i.conns) {
                char d = mods[i.mod].ports[x.port].dir;
                if (d == 'o' || d == 'b' || d == 'f') driven[x.net] = 1;
            }
        for (auto& i : m.insts) {
            if (mods[i.mod].kind != 'b') continue;
            for (auto& x : i.conns) {
                auto& p = mods[i.mod].ports[x.port];
                if (p.dir != '?') continue;
                p.dir = driven[x.net] ? 'i' : 'o';
                if (p.dir == 'o') driven[x.net] = 1;
            }
        }
    }
};

struct Json {
    std::string s;
    Json& raw(std::string_view v) { s += v; return *this; }
    Json& str(std::string_view v) { s += jsonStr(v); return *this; }
    Json& num(uint64_t v) { s += std::to_string(v); return *this; }
    void comma() { if (!s.empty() && s.back() != '[' && s.back() != '{') s += ','; }
};

std::string moduleJson(const Module& m) {
    Json j;
    j.raw("{\"ports\":[");
    for (size_t i = 0; i < m.ports.size(); i++) {
        auto& p = m.ports[i];
        j.comma();
        j.raw("{\"n\":").str(p.name).raw(",\"d\":").str(std::string(1, p.dir)).raw(",\"w\":").num(p.width);
        if (p.role) j.raw(",\"r\":").str(std::string(1, p.role));
        if (!p.type.empty()) j.raw(",\"t\":").str(p.type);
        if (i < m.portNet.size() && m.portNet[i] >= 0) j.raw(",\"net\":").num(uint64_t(m.portNet[i]));
        if (!p.fields.empty()) {
            j.raw(",\"f\":[");
            for (auto& [n, w] : p.fields) { j.comma(); j.raw("[").str(n).raw(",").num(w).raw("]"); }
            j.raw("]");
        }
        j.raw("}");
    }
    j.raw("],\"insts\":[");
    for (auto& i : m.insts) {
        j.comma();
        j.raw("{\"n\":").str(i.name).raw(",\"m\":").num(uint64_t(i.mod)).raw(",\"l\":").num(uint64_t(i.line));
        j.raw(",\"c\":[");
        for (auto& x : i.conns) { j.comma(); j.num(uint64_t(x.port)).raw(",").num(uint64_t(x.net)); }
        j.raw("]}");
    }
    j.raw("],\"nets\":[");
    for (auto& n : m.nets) {
        j.comma();
        j.raw("[").str(n.name).raw(",").num(n.width).raw(",")
            .num(uint64_t((n.logicDrives ? 1 : 0) | (n.logicUses ? 2 : 0))).raw(",")
            .str(n.role ? std::string(1, n.role) : "").raw("]");
    }
    j.raw("],\"regs\":[");
    for (auto& r : m.regs) {
        j.comma();
        j.raw("[").str(r.name).raw(",").num(r.bits).raw(",").str(std::string(1, r.kind)).raw(",")
            .str(r.clock).raw(",").str(r.edge).raw(",").str(r.reset).raw(",").str(r.resetName).raw("]");
    }
    return j.raw("]}").s;
}

struct Problem { std::string file; size_t line; std::string msg; };

bool hasExt(const fs::path& p, std::initializer_list<const char*> exts) {
    auto e = p.extension().string();
    for (auto& ch : e) ch = char(tolower(ch));
    for (auto x : exts) if (e == x) return true;
    return false;
}

std::string csvCell(std::string s) {
    if (s.find_first_of(",\"\n") == s.npos) return s;
    std::string o = "\"";
    for (char ch : s) { if (ch == '"') o += '"'; o += ch; }
    return o + "\"";
}

}  // namespace

Design analyze(const AnalyzeOptions& opt) {
    using clock = std::chrono::steady_clock;
    auto t0 = clock::now();
    Design d;
    std::error_code ec;
    fs::path root = fs::weakly_canonical(fs::path(opt.root), ec);
    if (ec || !fs::is_directory(root, ec)) {
        d.error = "폴더를 찾을 수 없습니다: " + opt.root;
        return d;
    }

    std::vector<std::string> files;
    std::set<std::string> incs;
    auto it = fs::recursive_directory_iterator(root, fs::directory_options::skip_permission_denied, ec);
    for (; !ec && it != fs::recursive_directory_iterator(); it.increment(ec)) {
        auto& p = it->path();
        auto name = p.filename().string();
        std::error_code e2;
        if (it->is_directory(e2)) {
            if (name == ".git" || name == ".svn") it.disable_recursion_pending();
            continue;
        }
        auto rel = "/" + u8(p.lexically_relative(root));  // "/tb/"가 최상위 폴더에도 맞도록
        bool skip = false;
        for (auto& x : opt.excludes) if (!x.empty() && rel.find(x) != rel.npos) skip = true;
        if (skip) continue;
        if (hasExt(p, {".v", ".sv"})) files.push_back(p.string());
        if (hasExt(p, {".v", ".sv", ".vh", ".svh", ".h", ".inc"})) incs.insert(p.parent_path().string());
    }
    std::sort(files.begin(), files.end());
    if (!opt.filelists.empty()) files.clear();  // filelist를 주면 그 목록만 읽는다
    if (files.empty() && opt.filelists.empty()) {
        d.error = "이 폴더 아래에 .v 또는 .sv 파일이 없습니다: " + u8(root);
        return d;
    }

    driver::Driver drv;
    drv.addStandardArgs();
    std::vector<std::string> args = {APP_NAME, "--ignore-unknown-modules", "--allow-use-before-declare",
                                     "--allow-hierarchical-const", "--error-limit=0", "-Wnone",
                                     "--timescale=1ns/1ps"};
    if (opt.singleUnit) args.push_back("--single-unit");
    for (auto& x : opt.includeDirs) { args.push_back("-I"); args.push_back(x); }
    for (auto& x : incs) { args.push_back("-I"); args.push_back(x); }
    for (auto& x : opt.defines) { args.push_back("-D"); args.push_back(x); }
    for (auto& x : opt.filelists) { args.push_back("-F"); args.push_back(x); }
    if (!opt.top.empty()) { args.push_back("--top"); args.push_back(opt.top); }
    for (auto& x : files) args.push_back(x);
    std::vector<const char*> argv;
    for (auto& a : args) argv.push_back(a.c_str());
    if (!drv.parseCommandLine(int(argv.size()), argv.data()) || !drv.processOptions()) {
        d.error = "옵션 또는 filelist를 처리하지 못했습니다. 실행한 창의 메시지를 확인하세요.";
        return d;
    }
    (void)drv.parseAllSources();  // 문법 오류는 아래에서 목록으로 보고한다

    auto& sm = drv.sourceManager;
    auto relPath = [&](SourceLocation loc) {
        auto full = sm.getFullPath(sm.getFullyOriginalLoc(loc).buffer());
        auto r = full.lexically_relative(root);
        return u8(r.empty() ? full : r);
    };

    // 같은 모듈을 정의한 파일이 여럿이면 경로 순서로 먼저인 파일만 쓴다.
    std::map<std::string, std::string> definedIn;
    std::map<std::string, std::vector<std::string>> dups;
    std::vector<std::shared_ptr<syntax::SyntaxTree>> kept;
    for (auto& tree : drv.syntaxTrees) {
        std::vector<std::pair<std::string, std::string>> names;
        for (auto& [syn, meta] : tree->getMetadata().nodeMeta) {
            if (syn->parent && syn->parent->kind == syntax::SyntaxKind::ModuleDeclaration) continue;
            names.push_back({std::string(syn->header->name.valueText()),
                             relPath(syn->header->name.location())});
        }
        size_t seen = 0;
        for (auto& [n, f] : names)
            if (definedIn.count(n)) { seen++; dups[n].push_back(f); }
        if (!names.empty() && seen == names.size() && !opt.singleUnit) continue;
        for (auto& [n, f] : names) definedIn.emplace(n, f);
        kept.push_back(tree);
    }
    drv.syntaxTrees = kept;

    std::vector<Problem> problems;
    size_t nErr = 0;
    for (auto& tree : drv.syntaxTrees)
        for (auto& dg : tree->diagnostics()) {
            if (!dg.isError()) continue;
            nErr++;
            if (problems.size() < 500 && dg.location)
                problems.push_back({relPath(dg.location),
                                    sm.getLineNumber(sm.getFullyOriginalLoc(dg.location)),
                                    drv.diagEngine.formatMessage(dg)});
        }

    auto t1 = clock::now();
    auto comp = drv.createCompilation();
    Analyzer an(sm, root);
    std::vector<std::pair<std::string, int>> tops;
    for (auto t : comp->getRoot().topInstances)
        if (t->isModule()) tops.push_back({std::string(t->name), an.moduleFor(*t)});
    if (tops.empty()) {
        d.error = opt.top.empty() ? "top 모듈을 찾지 못했습니다. 파일에 module 정의가 있는지 확인하세요."
                                  : "지정한 top 모듈을 찾지 못했습니다: " + opt.top;
        return d;
    }
    std::stable_sort(tops.begin(), tops.end(), [&](auto& a, auto& b) {
        return an.mods[a.second].totInst > an.mods[b.second].totInst;
    });
    // 기본 top 아래에서 모듈별 사용 횟수. 자식이 항상 나중에 만들어지지는 않으므로 깊이 순으로 푼다.
    std::vector<int> order(an.mods.size());
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](int a, int b) { return an.mods[a].depth > an.mods[b].depth; });
    an.mods[tops[0].second].uses = 1;
    for (int id : order)
        for (auto& i : an.mods[id].insts) an.mods[i.mod].uses += an.mods[id].uses;
    auto t2 = clock::now();

    auto ms = [](auto a, auto b) {
        return uint64_t(std::chrono::duration_cast<std::chrono::milliseconds>(b - a).count());
    };
    Json j;
    j.raw("{\"root\":").str(u8(root)).raw(",\"files\":").num(drv.syntaxTrees.size());
    j.raw(",\"parseMs\":").num(ms(t0, t1)).raw(",\"elabMs\":").num(ms(t1, t2));
    j.raw(",\"tops\":[");
    for (auto& [n, id] : tops) { j.comma(); j.raw("{\"n\":").str(n).raw(",\"m\":").num(uint64_t(id)).raw("}"); }
    j.raw("],\"errors\":").num(nErr).raw(",\"problems\":[");
    for (auto& p : problems) { j.comma(); j.raw("[").str(p.file).raw(",").num(p.line).raw(",").str(p.msg).raw("]"); }
    j.raw("],\"dups\":[");
    for (auto& [n, fs_] : dups) {
        j.comma(); j.raw("[").str(n).raw(",").str(definedIn[n]);
        for (auto& f : fs_) j.raw(",").str(f);
        j.raw("]");
    }
    j.raw("],\"modules\":[");
    d.ffCsv = "module,parameters,file,line,instances,ff_bits,memory_bits,latch_bits,"
              "total_ff_bits,total_memory_bits,total_latch_bits\n";
    for (auto& m : an.mods) {
        j.comma();
        j.raw("{\"n\":").str(m.name).raw(",\"k\":").str(std::string(1, m.kind)).raw(",\"p\":[");
        std::string ps;
        for (auto& [a, b] : m.params) {
            j.comma(); j.raw("[").str(a).raw(",").str(b).raw("]");
            ps += (ps.empty() ? "" : " ") + a + "=" + b;
        }
        j.raw("],\"file\":").str(m.file).raw(",\"line\":").num(m.line);
        j.raw(",\"ff\":").num(m.ff).raw(",\"mem\":").num(m.mem).raw(",\"lat\":").num(m.latch);
        j.raw(",\"tff\":").num(m.totFf).raw(",\"tmem\":").num(m.totMem).raw(",\"tlat\":").num(m.totLatch);
        j.raw(",\"ti\":").num(m.totInst).raw(",\"dep\":").num(uint64_t(m.depth)).raw(",\"use\":").num(m.uses);
        j.raw(",\"kids\":[");
        for (auto& i : m.insts) { j.comma(); j.raw("[").str(i.name).raw(",").num(uint64_t(i.mod)).raw("]"); }
        j.raw("]}");
        d.modules.push_back(moduleJson(m));
        if (m.kind == 'm' && m.uses)
            d.ffCsv += csvCell(m.name) + "," + csvCell(ps) + "," + csvCell(m.file) + "," +
                       std::to_string(m.line) + "," + std::to_string(m.uses) + "," + std::to_string(m.ff) +
                       "," + std::to_string(m.mem) + "," + std::to_string(m.latch) + "," +
                       std::to_string(m.totFf) + "," + std::to_string(m.totMem) + "," +
                       std::to_string(m.totLatch) + "\n";
    }
    d.summary = j.raw("]}").s;
    d.ok = true;
    return d;
}
