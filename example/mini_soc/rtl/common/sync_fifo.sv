module sync_fifo #(
  parameter int WIDTH = 32,
  parameter int AW    = 3
) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic             push,
  input  logic [WIDTH-1:0] din,
  input  logic             pop,
  output logic [WIDTH-1:0] dout,
  output logic [AW:0]      count,
  output logic             full,
  output logic             empty
);
  logic [WIDTH-1:0] mem [0:(1<<AW)-1];
  logic [AW:0] wptr, rptr;

  assign count = wptr - rptr;
  assign empty = (count == '0);
  assign full  = count[AW];
  assign dout  = mem[rptr[AW-1:0]];

  always_ff @(posedge clk)
    if (push && !full) mem[wptr[AW-1:0]] <= din;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      wptr <= '0;
      rptr <= '0;
    end else begin
      if (push && !full)  wptr <= wptr + 1'b1;
      if (pop  && !empty) rptr <= rptr + 1'b1;
    end
endmodule
