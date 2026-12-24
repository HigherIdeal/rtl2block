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
    std::vector<std::string> overridden;  // 이 인스턴스에서 값을 바꾼 파라미터 이름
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
    int clockNet = -1;
};

// 모듈 안에서 본 클럭 도메인. port가 있으면 실제 클럭은 상위에서 정해진다.
struct Dom {
    std::string name;
    int port = -1;
    uint64_t bits = 0;  // 이 도메인의 FF 비트 (하위 포함)
    std::string sel;    // 포트가 구조체나 배열이면 그 안의 위치 (예: .clk_main)
};

// 구조체나 배열에서 골라낸 클럭. net은 base의 sel 부분을 가리킨다.
struct SubNet {
    int net, base;
    std::string sel;
};

struct Cdc {
    int net, from, to;
    bool sync;  // 받는 쪽 이름에 sync가 있음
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
    std::vector<Dom> doms;
    std::vector<int> netDom;                    // net -> 도메인 (-1: 클럭 아님)
    std::vector<int> through;                   // 출력 포트 -> 같은 클럭인 입력 포트
    std::vector<std::vector<int>> portLaunch;   // 출력 포트를 구동하는 FF의 도메인
    std::vector<std::vector<int>> portCapture;  // 입력 포트를 받는 FF의 도메인
    std::vector<std::pair<int, int>> portComb;  // 조합 경로 (입력 포트, 출력 포트)
    std::vector<Cdc> cdc;
    std::vector<SubNet> subs;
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

bool looksSync(std::string s) {
    for (auto& c : s) c = char(tolower(c));
    for (size_t p = s.find("sync"); p != s.npos; p = s.find("sync", p + 1))
        if (p == 0 || s[p - 1] != 'a') return true;  // async는 제외
    return false;
}

bool looksClock(std::string s) {
    for (auto& c : s) c = char(tolower(c));
    return s.find("clk") != s.npos || s.find("clock") != s.npos || s == "cp" || s == "ck" || s == "cpn";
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
        // 신호 흐름 그래프. 음수는 가상 노드(-1, -2, ...)다.
        std::vector<std::pair<int, int>> comb;
        struct Seq { int node, clock; bool sync; };
        std::vector<Seq> captures, launches;
        std::unordered_map<int, std::vector<int>> assignedFrom;
        int virtuals = 0;
        std::map<std::pair<int, std::string>, int> subNets;
        void flow(const std::vector<int>& from, const std::vector<int>& to) {
            if (from.size() * to.size() <= 16) {
                for (int a : from) for (int b : to) if (a != b) comb.push_back({a, b});
                return;
            }
            int v = -++virtuals;
            for (int a : from) comb.push_back({a, v});
            for (int b : to) comb.push_back({v, b});
        }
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

    int subNet(Ctx& c, int base, const std::string& sel) {
        auto [it, fresh] = c.subNets.try_emplace({base, sel}, int(mods[c.id].nets.size()));
        if (fresh) {
            Net n;
            n.name = mods[c.id].nets[base].name + sel;
            mods[c.id].nets.push_back(n);
            c.alias.push_back(it->second);
        }
        return it->second;
    }

    // clocks.clk_main, clk[2] 같은 식이면 해당 부분을 가리키는 net, 아니면 -1
    int selectedNet(Ctx& c, const Expression& e) {
        std::string sel;
        const Expression* p = &strip(e);
        while (true) {
            if (p->kind == ExpressionKind::MemberAccess) {
                auto& m = p->as<MemberAccessExpression>();
                sel = "." + std::string(m.member.name) + sel;
                p = &m.value();
            }
            else if (p->kind == ExpressionKind::ElementSelect) {
                auto& x = p->as<ElementSelectExpression>();
                EvalContext ec(ASTContext(c.body, LookupLocation::max));
                auto v = x.selector().eval(ec);
                if (!v.isInteger()) return -1;
                sel = "[" + v.integer().toString(LiteralBase::Decimal, false) + "]" + sel;
                p = &x.value();
            }
            else break;
        }
        if (sel.empty()) return -1;
        auto sym = p->getSymbolReference();
        if (!sym || !isSignal(*sym) || isLocalVar(*sym)) return -1;
        return subNet(c, netFor(c, sym), sel);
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
                    std::vector<int> outs, ins;
                    for (auto e : s.as<PrimitiveInstanceSymbol>().getPortConnections()) {
                        if (e) {
                            auto& x = e->kind == ExpressionKind::Assignment
                                          ? e->as<AssignmentExpression>().left() : *e;
                            for (int n : netsIn(c, x)) {
                                (first ? mods[c.id].nets[n].logicDrives
                                       : mods[c.id].nets[n].logicUses) = true;
                                (first ? outs : ins).push_back(n);
                            }
                        }
                        first = false;
                    }
                    c.flow(ins, outs);
                    if (outs.size() == 1) c.assignedFrom[outs[0]] = ins;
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
                            auto from = netsIn(c, *init);
                            for (int u : from) mods[c.id].nets[u].logicUses = true;
                            c.flow(from, {n});
                            c.assignedFrom[n] = from;
                        }
                    }
                    break;
                default: break;
            }
        }
    }

    void markLogic(Ctx& c, const Expression& e) {
        auto v = makeVisitor([&](auto& self, const AssignmentExpression& a) {
            auto to = netsIn(c, a.left()), from = netsIn(c, a.right());
            for (int n : to) mods[c.id].nets[n].logicDrives = true;
            for (int n : from) mods[c.id].nets[n].logicUses = true;
            c.flow(from, to);
            if (to.size() == 1) {
                c.assignedFrom[to[0]] = from;
                if (looksClock(mods[c.id].nets[to[0]].name)) {
                    int l = selectedNet(c, a.left()), r = selectedNet(c, a.right());
                    if (l >= 0) c.assignedFrom[l] = r >= 0 ? std::vector<int>{r} : from;
                    else if (r >= 0) c.assignedFrom[to[0]] = {r};
                }
            }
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
        for (auto p : inst.body.getParameters())
            if (!p->isLocalParam() && p->symbol.kind == SymbolKind::Parameter &&
                p->symbol.as<ParameterSymbol>().isOverridden())
                out.overridden.push_back(std::string(p->symbol.name));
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
            if (mods[child].ports[it->second].width == 1 &&
                (mods[child].ports[it->second].role == 'c' || looksClock(std::string(pc->port.name))))
                if (int n = selectedNet(c, x); n >= 0) out.conns.push_back({it->second, n});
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

        Reg proto;
        proto.kind = isLatch ? 'l' : 'f';
        if (isFf) describeClock(c, *st, edges, proto);

        // 읽는 신호와 쓰는 신호를 모아 로직 사용과 신호 흐름으로 표시한다.
        std::set<int> conds, written;
        std::vector<std::pair<std::vector<int>, std::vector<int>>> moves;
        auto use = makeVisitor(
            [&](auto&, const AssignmentExpression& a) {
                auto to = netsIn(c, a.left()), from = netsIn(c, a.right());
                written.insert(to.begin(), to.end());
                for (int n : from) mods[c.id].nets[n].logicUses = true;
                moves.push_back({std::move(from), std::move(to)});
            },
            [&](auto&, const NamedValueExpression& e) {
                if (isSignal(e.symbol) && !isLocalVar(e.symbol)) conds.insert(netFor(c, &e.symbol));
            },
            [&](auto&, const HierarchicalValueExpression& e) {
                if (isSignal(e.symbol)) conds.insert(netFor(c, &e.symbol));
            });
        st->visit(use);
        for (int n : conds) mods[c.id].nets[n].logicUses = true;
        for (int n : written) mods[c.id].nets[n].logicDrives = true;
        if (isFf) {
            auto sync = [&](const std::vector<int>& to) {
                for (int n : to) if (looksSync(mods[c.id].nets[n].name)) return true;
                return looksSync(mods[c.id].name);
            };
            if (proto.clockNet >= 0) {
                for (auto& [from, to] : moves)
                    for (int n : from) c.captures.push_back({n, proto.clockNet, sync(to)});
                for (int n : conds) c.captures.push_back({n, proto.clockNet, looksSync(mods[c.id].name)});
                for (int n : written) c.launches.push_back({n, proto.clockNet, false});
            }
        }
        else {
            for (auto& [from, to] : moves) c.flow(from, to);
            c.flow({conds.begin(), conds.end()}, {written.begin(), written.end()});
        }
        if (!isFf && !isLatch) return;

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
        if (int n = selectedNet(c, *clk->expr); n >= 0) {   // posedge clks.clk_a
            r.clock = mods[c.id].nets[n].name;
            c.clockNets.insert(r.clockNet = n);
        }
        else if (auto sym = clk->expr->getSymbolReference()) {
            r.clock = scopedName(*sym, c.body);
            if (isSignal(*sym)) c.clockNets.insert(r.clockNet = netFor(c, sym));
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

        for (auto& x : m.regs) if (x.clockNet >= 0) x.clockNet = remap[x.clockNet];

        // 하위 모듈의 clock/reset 포트에 이어진 net도 clock/reset이다.
        for (auto& i : m.insts)
            for (auto& x : i.conns)
                if (char r = mods[i.mod].ports[x.port].role)
                    if (m.nets[x.net].width == 1 && !m.nets[x.net].role) m.nets[x.net].role = r;
        inferBlackboxDirs(m);
        std::sort(m.insts.begin(), m.insts.end(), [](auto& a, auto& b) { return a.name < b.name; });
        clockDomains(c, m, remap);
        for (size_t i = 0; i < m.ports.size(); i++)
            if (m.portNet[i] >= 0) m.ports[i].role = m.nets[m.portNet[i]].role;

        m.totFf = m.ff; m.totMem = m.mem; m.totLatch = m.latch;
        for (auto& i : m.insts) {
            auto& k = mods[i.mod];
            m.totFf += k.totFf; m.totMem += k.totMem; m.totLatch += k.totLatch;
            m.totInst += 1 + k.totInst;
            m.depth = std::max(m.depth, k.depth + 1);
        }
    }

    static void addTo(std::vector<int>& v, int x) {
        if (v.size() < 8 && std::find(v.begin(), v.end(), x) == v.end()) v.push_back(x);
    }

    // 클럭 도메인을 정하고, 도메인을 건너는 신호를 찾는다.
    void clockDomains(Ctx& c, Module& m, const std::vector<int>& remap) {
        // 하위 모듈이 구조체 포트에서 골라 쓰는 클럭을 이 모듈의 net으로 만든다.
        std::map<std::pair<int, std::string>, int> subAt;
        auto sub = [&](int base, const std::string& sel) {
            auto [it, fresh] = subAt.try_emplace({base, sel}, int(m.nets.size()));
            if (fresh) {
                Net n;
                n.name = m.nets[base].name + sel;
                m.nets.push_back(n);
                m.subs.push_back({it->second, base, sel});
            }
            return it->second;
        };
        for (auto& [k, n] : c.subNets) {
            subAt[{remap[k.first], k.second}] = remap[n];
            m.subs.push_back({remap[n], remap[k.first], k.second});
        }
        for (auto& i : m.insts)
            for (auto& d : mods[i.mod].doms)
                if (d.port >= 0 && !d.sel.empty())
                    for (auto& x : i.conns) if (x.port == d.port) { sub(x.net, d.sel); break; }

        const int N = int(m.nets.size());
        std::vector<const SubNet*> subOf(N);
        for (auto& x : m.subs) subOf[x.net] = &x;
        std::vector<int> inPort(N, -1);
        for (size_t i = 0; i < m.ports.size(); i++)
            if (m.portNet[i] >= 0 && m.ports[i].dir == 'i') inPort[m.portNet[i]] = int(i);

        // 클럭 게이트처럼 클럭 하나만 통과시키는 회로는 원래 클럭으로 거슬러 올라간다.
        std::vector<int> from(N, -1);
        for (auto& [to, srcs] : c.assignedFrom) {
            int t = remap[to], pick = -1, cnt = 0;
            if (m.nets[t].width != 1) continue;
            for (int x : srcs) {
                int n = remap[x];
                if (n == t || n == pick || m.nets[n].width != 1) continue;
                if (m.nets[n].role == 'c' || looksClock(m.nets[n].name)) { pick = n; cnt++; }
            }
            if (cnt == 1) from[t] = pick;
        }
        for (auto& i : m.insts) {
            auto& k = mods[i.mod];
            int only = -1, cnt = 0;
            if (k.kind == 'b')
                for (auto& x : i.conns)
                    if (k.ports[x.port].dir == 'i' && looksClock(k.ports[x.port].name)) { only = x.net; cnt++; }
            for (auto& x : i.conns) {
                if (k.ports[x.port].dir != 'o' || k.ports[x.port].width != 1) continue;
                if (k.kind == 'b') { if (cnt == 1 && only != x.net) from[x.net] = only; continue; }
                int in = k.through[x.port];
                if (in < 0) continue;
                for (auto& y : i.conns) if (y.port == in && y.net != x.net) from[x.net] = y.net;
            }
        }
        auto resolve = [&](int n) {
            for (int k = 0; k < 64 && inPort[n] < 0 && from[n] >= 0; k++) n = from[n];
            return n;
        };
        m.netDom.assign(N, -1);
        auto domOf = [&](int n) {
            int root = resolve(n);
            if (m.netDom[root] < 0) {
                m.netDom[root] = int(m.doms.size());
                auto* x = subOf[root];
                m.doms.push_back({m.nets[root].name, inPort[x ? x->base : root], 0, x ? x->sel : ""});
                if (m.nets[root].width == 1) m.nets[root].role = 'c';
            }
            return m.netDom[n] = m.netDom[root];
        };
        for (auto& r : m.regs)
            if (r.kind == 'f' && r.clockNet >= 0) m.doms[domOf(r.clockNet)].bits += r.bits;

        // 신호 흐름 그래프: 노드 0..N-1은 net, 그 뒤는 가상 노드
        const int V = N + c.virtuals;
        auto node = [&](int x) { return x < 0 ? N - x - 1 : remap[x]; };
        std::vector<std::vector<int>> fwd(V), bwd(V), launch(V), capture(V);
        auto skip = [&](int n) { return n < N && m.nets[n].role != 0; };
        auto edge = [&](int a, int b) {
            if (a == b || skip(a) || skip(b)) return;
            fwd[a].push_back(b);
            bwd[b].push_back(a);
        };
        struct End { int net, dom; bool sync; };
        std::vector<End> ends;
        std::vector<std::vector<int>> maps(m.insts.size());
        for (size_t q = 0; q < m.insts.size(); q++) {
            auto& i = m.insts[q];
            auto& k = mods[i.mod];
            if (k.kind == 'b') continue;
            std::unordered_map<int, std::vector<int>> at;
            for (auto& x : i.conns) at[x.port].push_back(x.net);
            for (auto& d : k.doms) {
                int id = -1;
                if (d.port >= 0 && at.count(d.port)) id = domOf(d.sel.empty() ? at[d.port][0] : sub(at[d.port][0], d.sel));
                else {
                    id = int(m.doms.size());
                    m.doms.push_back({i.name + "." + d.name, -1, 0, ""});
                }
                m.doms[id].bits += d.bits;
                maps[q].push_back(id);
            }
        }
        for (auto& [a, b] : c.comb) edge(node(a), node(b));
        for (auto& x : c.launches) addTo(launch[node(x.node)], domOf(remap[x.clock]));
        for (auto& x : c.captures) {
            int n = node(x.node), d = domOf(remap[x.clock]);
            if (skip(n) || looksReset(m.nets[n].name)) continue;
            addTo(capture[n], d);
            ends.push_back({n, d, x.sync});
        }
        for (size_t q = 0; q < m.insts.size(); q++) {
            auto& i = m.insts[q];
            auto& k = mods[i.mod];
            if (k.kind == 'b') continue;
            std::unordered_map<int, std::vector<int>> at;
            for (auto& x : i.conns) at[x.port].push_back(x.net);
            for (auto& x : i.conns) {
                for (int d : k.portLaunch[x.port]) addTo(launch[x.net], maps[q][d]);
                if (skip(x.net)) continue;
                for (int d : k.portCapture[x.port]) {
                    addTo(capture[x.net], maps[q][d]);
                    ends.push_back({x.net, maps[q][d], looksSync(k.name) || looksSync(i.name)});
                }
            }
            for (auto [a, b] : k.portComb)
                if (at.count(a) && at.count(b))
                    for (int x : at[a]) for (int y : at[b]) edge(x, y);
        }
        auto spread = [&](std::vector<std::vector<int>>& val, const std::vector<std::vector<int>>& next) {
            std::vector<int> work;
            for (int n = 0; n < V; n++) if (!val[n].empty()) work.push_back(n);
            while (!work.empty()) {
                int n = work.back();
                work.pop_back();
                for (int t : next[n]) {
                    size_t before = val[t].size();
                    for (int d : val[n]) addTo(val[t], d);
                    if (val[t].size() != before) work.push_back(t);
                }
            }
        };
        spread(launch, fwd);
        spread(capture, bwd);

        std::set<std::tuple<int, int, int>> seen;
        for (auto& e : ends)
            for (int d : launch[e.net])
                if (d != e.dom && seen.insert({e.net, d, e.dom}).second) m.cdc.push_back({e.net, d, e.dom, e.sync});

        // 상위 모듈이 쓸 포트 요약
        const size_t P = m.ports.size();
        m.through.assign(P, -1);
        m.portLaunch.assign(P, {});
        m.portCapture.assign(P, {});
        std::vector<int> outs, ins;
        for (size_t i = 0; i < P; i++) {
            int n = m.portNet[i];
            if (n < 0) continue;
            char d = m.ports[i].dir;
            if (d == 'o' || d == 'b' || d == 'f') {
                m.portLaunch[i] = launch[n];
                outs.push_back(int(i));
                int root = resolve(n);
                if (d == 'o' && m.ports[i].width == 1 && inPort[root] >= 0) m.through[i] = inPort[root];
            }
            if (d == 'i' || d == 'b' || d == 'f') { m.portCapture[i] = capture[n]; ins.push_back(int(i)); }
        }
        // 입력에서 출력까지의 조합 경로. 너무 크면 생략한다 (CDC 후보를 놓칠 수 있음).
        std::vector<int> stamp(V, -1);
        size_t budget = 20000000;
        for (int in : ins) {
            int s0 = m.portNet[in];
            if (fwd[s0].empty() && std::none_of(outs.begin(), outs.end(), [&](int o) { return m.portNet[o] == s0 && o != in; })) continue;
            std::vector<int> work{s0};
            stamp[s0] = in;
            while (!work.empty() && budget) {
                int n = work.back();
                work.pop_back();
                for (int t : fwd[n]) {
                    if (budget) budget--;
                    if (stamp[t] != in) { stamp[t] = in; work.push_back(t); }
                }
            }
            for (int o : outs)
                if (o != in && stamp[m.portNet[o]] == in && m.portComb.size() < 20000) m.portComb.push_back({in, o});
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
        j.raw("]");
        if (!i.overridden.empty()) {
            j.raw(",\"o\":[");
            for (auto& o : i.overridden) { j.comma(); j.str(o); }
            j.raw("]");
        }
        j.raw("}");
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
    j.raw("],\"doms\":[");
    for (auto& x : m.doms) {
        j.comma();
        j.raw("[").str(x.name).raw(",").raw(std::to_string(x.port)).raw(",").num(x.bits).raw(",").str(x.sel).raw("]");
    }
    j.raw("],\"nd\":[");
    for (size_t i = 0; i < m.netDom.size(); i++)
        if (m.netDom[i] >= 0) { j.comma(); j.num(i).raw(",").num(uint64_t(m.netDom[i])); }
    j.raw("],\"cdc\":[");
    for (auto& x : m.cdc) {
        j.comma();
        j.raw("[").num(uint64_t(x.net)).raw(",").num(uint64_t(x.from)).raw(",").num(uint64_t(x.to))
            .raw(x.sync ? ",1]" : ",0]");
    }
    return j.raw("]}").s;
}

// top부터 내려가며 실제 클럭 이름으로 바꿔, 정말 다른 클럭 사이인 것만 남긴다.
// 같은 모듈에 같은 클럭이 들어오는 인스턴스는 한 번만 보고한다.
struct CdcWalk {
    const std::deque<Module>& mods;
    std::set<std::string> visited;
    Json out;
    size_t rows = 0;
    static constexpr size_t limit = 5000;

    // portClock: 포트별 클럭 이름. 구조체 포트는 연결된 신호 이름(그 뒤에 sel을 붙인다).
    void walk(int id, const std::string& path, const std::vector<std::string>& portClock) {
        auto& m = mods[id];
        if (m.kind == 'b' || m.doms.empty()) return;
        std::vector<std::string> name(m.doms.size());
        std::string key = std::to_string(id);
        for (size_t d = 0; d < name.size(); d++) {
            int p = m.doms[d].port;
            name[d] = p >= 0 && p < int(portClock.size()) && !portClock[p].empty() ? portClock[p] + m.doms[d].sel
                                                                                   : path + "\n" + m.doms[d].name;
            if (p >= 0) key += "|" + name[d];
        }
        if (!visited.insert(key).second) return;
        for (auto& x : m.cdc) {
            if (name[x.from] == name[x.to]) continue;
            if (rows++ >= limit) continue;
            out.comma();
            out.raw("[").str(path).raw(",").num(uint64_t(x.net)).raw(",").str(m.nets[x.net].name).raw(",")
                .num(m.nets[x.net].width).raw(",").str(name[x.from]).raw(",").str(name[x.to])
                .raw(x.sync ? ",1]" : ",0]");
        }
        for (auto& i : m.insts) {
            auto& k = mods[i.mod];
            if (k.doms.empty()) continue;
            std::vector<std::string> pc(k.ports.size());
            for (auto& x : i.conns)
                if (m.netDom[x.net] >= 0 && pc[x.port].empty()) pc[x.port] = name[m.netDom[x.net]];
            for (auto& d : k.doms) {
                if (d.port < 0 || d.sel.empty()) continue;
                for (auto& x : i.conns) {
                    if (x.port != d.port) continue;
                    pc[x.port] = path + "\n" + m.nets[x.net].name;
                    for (size_t q = 0; q < m.ports.size(); q++)
                        if (m.portNet[q] == x.net && m.ports[q].dir == 'i' && q < portClock.size() && !portClock[q].empty())
                            pc[x.port] = portClock[q];
                    break;
                }
            }
            walk(i.mod, path + "\n" + i.name, pc);
        }
    }
};

struct Problem { size_t count = 0; std::vector<std::pair<size_t, std::string>> first; };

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

// 폴더 아래의 RTL 파일을 찾는다. source가 거짓이면 헤더다.
void collect(const AnalyzeOptions& opt, const fs::path& root,
             const std::function<void(const fs::path&, bool)>& found) {
    std::error_code ec;
    auto it = fs::recursive_directory_iterator(root, fs::directory_options::skip_permission_denied, ec);
    for (; !ec && it != fs::recursive_directory_iterator(); it.increment(ec)) {
        auto& p = it->path();
        std::error_code e2;
        if (it->is_directory(e2)) {
            auto name = p.filename().string();
            if (name == ".git" || name == ".svn") it.disable_recursion_pending();
            continue;
        }
        bool source = hasExt(p, {".v", ".sv"});
        if (!source && !hasExt(p, {".vh", ".svh", ".h", ".inc"})) continue;
        auto rel = "/" + u8(p.lexically_relative(root));  // "/tb/"가 최상위 폴더에도 맞도록
        if (std::none_of(opt.excludes.begin(), opt.excludes.end(),
                         [&](auto& x) { return !x.empty() && rel.find(x) != rel.npos; }))
            found(p, source);
    }
}

}  // namespace

uint64_t fingerprint(const AnalyzeOptions& opt, const std::vector<std::string>& files) {
    std::set<std::string> all(files.begin(), files.end());
    std::error_code ec;
    auto root = fs::weakly_canonical(fs::path(opt.root), ec);
    if (opt.filelists.empty()) collect(opt, root, [&](const fs::path& p, bool) { all.insert(p.string()); });
    for (auto& f : opt.filelists) all.insert(f);
    uint64_t h = 14695981039346656037ull;
    auto mix = [&](uint64_t v) { h = (h ^ v) * 1099511628211ull; };
    for (auto& f : all) {
        mix(std::hash<std::string>{}(f));
        auto t = fs::last_write_time(f, ec);
        mix(ec ? 0 : uint64_t(t.time_since_epoch().count()));
        auto n = fs::file_size(f, ec);
        mix(ec ? 0 : uint64_t(n));
    }
    return h;
}

Design analyze(const AnalyzeOptions& opt) {
    using clock = std::chrono::steady_clock;
    auto t0 = clock::now();
    Design d;
    std::error_code ec;
    fs::path root = fs::weakly_canonical(fs::path(opt.root), ec);
    if (ec || !fs::is_directory(root, ec)) {
        d.error = "Folder not found: " + opt.root;
        return d;
    }

    std::vector<std::string> files;
    std::set<std::string> incs;
    collect(opt, root, [&](const fs::path& p, bool source) {
        if (source) files.push_back(p.string());
        incs.insert(p.parent_path().string());
    });
    std::sort(files.begin(), files.end());
    if (!opt.filelists.empty()) files.clear();  // filelist를 주면 그 목록만 읽는다
    if (files.empty() && opt.filelists.empty()) {
        d.error = "No .v or .sv files under this folder: " + u8(root);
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
        d.error = "Could not process the options or filelist. See the messages in the program window.";
        return d;
    }
    (void)drv.parseAllSources();  // 문법 오류는 아래에서 목록으로 보고한다

    auto& sm = drv.sourceManager;
    for (auto b : sm.getAllBuffers())
        if (auto& f = sm.getFullPath(b); !f.empty()) d.files.push_back(f.string());
    d.fingerprint = fingerprint(opt, d.files);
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

    std::map<std::string, Problem> problems;
    size_t nErr = 0;
    for (auto& tree : drv.syntaxTrees)
        for (auto& dg : tree->diagnostics()) {
            if (!dg.isError()) continue;
            nErr++;
            if (!dg.location) continue;
            auto& p = problems[relPath(dg.location)];
            if (p.count++ < 5)
                p.first.push_back({sm.getLineNumber(sm.getFullyOriginalLoc(dg.location)),
                                   drv.diagEngine.formatMessage(dg)});
        }

    auto t1 = clock::now();
    auto comp = drv.createCompilation();
    Analyzer an(sm, root);
    std::vector<std::pair<std::string, int>> tops;
    for (auto t : comp->getRoot().topInstances)
        if (t->isModule()) tops.push_back({std::string(t->name), an.moduleFor(*t)});
    if (tops.empty()) {
        d.error = opt.top.empty() ? "No top module found. Check that the files contain module definitions."
                                  : "Top module not found: " + opt.top;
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
    for (auto& [f, p] : problems) {
        j.comma();
        j.raw("[").str(f).raw(",").num(p.count).raw(",[");
        for (auto& [l, msg] : p.first) { j.comma(); j.raw("[").num(l).raw(",").str(msg).raw("]"); }
        j.raw("]]");
    }
    j.raw("],\"dups\":[");
    for (auto& [n, fs_] : dups) {
        j.comma(); j.raw("[").str(n).raw(",").str(definedIn[n]);
        for (auto& f : fs_) j.raw(",").str(f);
        j.raw("]");
    }
    CdcWalk cdc{an.mods, {}, {}};
    cdc.walk(tops[0].second, tops[0].first, {});
    j.raw("],\"cdcTotal\":").num(cdc.rows).raw(",\"cdc\":[").raw(cdc.out.s);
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
        d.netNames.emplace_back();
        if (m.uses) for (auto& n : m.nets) d.netNames.back().push_back(n.name);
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
