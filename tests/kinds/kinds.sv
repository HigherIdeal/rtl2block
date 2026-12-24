// FSM, FIFO, 메모리 자동 인식 시험. 이름이 힌트가 되지 않게 지었다.
module two_proc (input logic clk, rst_n, start, input logic [3:0] len, output logic busy);
  typedef enum logic [1:0] {IDLE, LOAD, RUN, DONE} st_e;
  st_e st_q, st_d;
  logic [3:0] cnt;
  always_comb begin
    st_d = st_q;
    case (st_q)
      IDLE: if (start) st_d = LOAD;
      LOAD: st_d = (len == 0) ? DONE : RUN;
      RUN: if (cnt == len) st_d = DONE;
      default: st_d = IDLE;
    endcase
  end
  always_ff @(posedge clk or negedge rst_n) if (!rst_n) st_q <= IDLE; else st_q <= st_d;
  always_ff @(posedge clk) if (st_q == RUN) cnt <= cnt + 1; else cnt <= 0;
  assign busy = st_q != IDLE;
endmodule

module one_proc (input clk, rst, a, b, stop, output reg y);
  localparam S0 = 2'd0, S1 = 2'd1, S2 = 2'd2;
  reg [1:0] s;
  always @(posedge clk)
    if (rst) s <= S0;
    else if (stop) s <= S0;
    else if (s == S0) begin if (a) s <= S1; end
    else if (s == S1) begin if (b) s <= S2; else if (a) s <= S0; end
    else s <= S0;
  always @(posedge clk) y <= s == S2;
endmodule

// 상태 FF가 하위 모듈에 있는 경우
module holder #(parameter type T = logic, parameter logic [2:0] ResetValue = '0) (input clk, rst_n, input T d, output T q);
  always @(posedge clk or negedge rst_n) if (!rst_n) q <= T'(ResetValue); else q <= d;
endmodule
module split (input clk, rst_n, go, output o);
  typedef enum logic [2:0] {A = 3'b001, B = 3'b010, C = 3'b100} t;
  t cur, nxt;
  holder #(.T(t), .ResetValue(3'b010)) u_h (.clk, .rst_n, .d(nxt), .q(cur));
  always_comb begin
    nxt = cur;
    unique case (cur) A: if (go) nxt = B; B: nxt = C; C: nxt = A; default: nxt = A; endcase
  end
  assign o = cur == C;
endmodule

// FSM이 아닌 것: 카운터, 플래그, 디코더
module plain (input clk, rst, set, clr, input [1:0] sel, output reg [1:0] c, output reg f, output reg [1:0] m);
  always @(posedge clk) if (rst) c <= 0; else case (c) 2'd3: c <= 0; default: c <= c + 1; endcase
  always @(posedge clk) if (rst) f <= 0; else if (set && f == 0) f <= 1; else if (clr) f <= 0;
  always @(posedge clk) case (sel) 0: m <= 2; 1: m <= 3; 2: m <= 0; default: m <= 1; endcase
endmodule

module pipe8 #(parameter W = 16) (input clk, rst_n, push, pop, input [W-1:0] din, output [W-1:0] dout, output full, empty);
  reg [W-1:0] slots [0:7];
  reg [3:0] head, tail;
  assign dout = slots[tail[2:0]];
  assign empty = head == tail;
  assign full = head == {~tail[3], tail[2:0]};
  always @(posedge clk) if (push && !full) slots[head[2:0]] <= din;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin head <= 0; tail <= 0; end
    else begin if (push && !full) head <= head + 1; if (pop && !empty) tail <= tail + 1; end
endmodule

module store (input clk, we, input [5:0] wa, ra, input [31:0] d, output reg [31:0] q);
  reg [31:0] cells [0:63];
  always @(posedge clk) begin if (we) cells[wa] <= d; q <= cells[ra]; end
endmodule

module kinds_top (input clk, rst_n, start, input [3:0] len, input [15:0] din, input [31:0] w, output [15:0] dout, output [31:0] q, q2, output [7:0] o);
  two_proc u_two (.clk, .rst_n, .start, .len, .busy(o[0]));
  one_proc u_one (.clk, .rst(~rst_n), .a(din[0]), .b(din[1]), .stop(din[2]), .y(o[1]));
  split u_split (.clk, .rst_n, .go(start), .o(o[2]));
  plain u_plain (.clk, .rst(~rst_n), .set(start), .clr(din[3]), .sel(din[1:0]), .c(), .f(o[3]), .m());
  pipe8 u_pipe (.clk, .rst_n, .push(start), .pop(din[4]), .din, .dout, .full(o[4]), .empty(o[5]));
  store u_store (.clk, .we(start), .wa(w[5:0]), .ra(w[11:6]), .d(w), .q);
  SRAM_64x32 u_macro (.CLK(clk), .ADDR(w[5:0]), .D(w), .Q(q2));
endmodule
