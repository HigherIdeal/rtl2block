// 자동 시험용 작은 설계
interface bus_if #(parameter W = 8) (input logic clk);
  logic [W-1:0] data;
  logic valid;
  modport src(output data, valid);
  modport dst(input data, valid);
endinterface

package p;
  typedef struct packed { logic [3:0] op; logic [11:0] addr; } req_t;
endpackage

module leaf #(parameter W = 4) (input clk, rst_n, input [W-1:0] d, output reg [W-1:0] q);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) q <= 0; else q <= d;
endmodule

module producer (input clk, input p::req_t req, bus_if.src m);
  reg [7:0] mem [0:15];
  logic [2:0] cnt;
  integer i;
  always_ff @(posedge clk) begin
    if (req.op == 0) cnt <= '0; else cnt <= cnt + 1;
    mem[req.addr[3:0]] <= req.addr[7:0];
  end
  always @(posedge clk) begin i = 0; end
  assign m.data = mem[cnt];
  assign m.valid = cnt[0];
endmodule

module consumer (input clk, rst, bus_if.dst s, output logic [7:0] o, output logic neg);
  always_ff @(posedge clk) if (rst) o[3:0] <= 0; else o[3:0] <= s.data[3:0];
  assign o[7:4] = s.data[7:4];
  always_ff @(negedge clk) neg <= s.valid;
endmodule

module lat (input en, input [4:0] d, output logic [4:0] q);
  always_latch if (en) q = d;
endmodule

module top (input clk, rst_n, input p::req_t req, output [7:0] o, output [31:0] qs, output [4:0] lq);
  bus_if #(.W(8)) b (.clk(clk));
  wire [7:0] ow, bb;
  producer u_p (.clk, .req, .m(b));
  consumer u_c (.clk, .rst(~rst_n), .s(b), .o(ow), .neg());
  assign o = ow;
  for (genvar i = 0; i < 4; i++) begin : g
    leaf #(.W(8)) u_leaf (.clk(clk), .rst_n(rst_n), .d(bb), .q(qs[i*8 +: 8]));
  end
  if (0) begin : never leaf u_never (.clk(clk), .rst_n(rst_n), .d(4'd0), .q()); end
  mystery_ip u_ip (.a(ow), .y(bb));
  lat u_lat (.en(req.op[0]), .d(ow[4:0]), .q(lq));
endmodule
