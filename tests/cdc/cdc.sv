// clk_a -> clk_b로 건너가는 신호는 raw(동기화기 없음)와 flag(동기화기 있음) 둘뿐이어야 한다.
typedef struct packed { logic clk_a; logic clk_b; } clks_t;

module gate (input logic clk_i, en, output logic clk_o);
  logic lat;
  always_latch if (!clk_i) lat = en;
  assign clk_o = clk_i & lat;
endmodule

module src (input logic clk, input logic d, output logic q, output logic [3:0] bus);
  logic gclk;
  gate u_gate (.clk_i(clk), .en(d), .clk_o(gclk));
  always_ff @(posedge gclk) q <= d;            // 게이트된 클럭도 clk 도메인
  always_ff @(posedge clk) bus <= {4{q}};      // 같은 도메인이므로 후보 아님
endmodule

module sync2 (input logic clk, input logic d, output logic q);
  logic m;
  always_ff @(posedge clk) begin m <= d; q <= m; end
endmodule

module sub (input clks_t clks, input logic d, output logic [3:0] o, output logic s);
  logic flag; logic [3:0] raw, mixed;
  src u_src (.clk(clks.clk_a), .d(d), .q(flag), .bus(raw));
  sync2 u_sync (.clk(clks.clk_b), .d(flag), .q(s));
  assign mixed = raw ^ 4'h5;
  always_ff @(posedge clks.clk_b) o <= mixed;
endmodule

module cdc_top (input logic ca, cb, d, output logic [3:0] o, output logic s);
  clks_t clks;
  assign clks.clk_a = ca;
  assign clks.clk_b = cb;
  sub #() u_sub (.clks(clks), .d(d), .o(o), .s(s));
endmodule
