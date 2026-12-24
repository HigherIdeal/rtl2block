//   0x00 OUT, 0x04 OE, 0x08 IN(동기화된 입력)
module apb_gpio (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
  input  logic [15:0] gpio_i,
  output logic [15:0] gpio_o,
  output logic [15:0] gpio_oe
);
  logic        wr_en;
  logic [15:0] gpio_sync;
  assign wr_en  = psel && penable && pwrite;
  assign pready = 1'b1;

  cdc_sync #(.WIDTH(16)) u_in_sync (.clk(clk), .rst_n(rst_n), .d(gpio_i), .q(gpio_sync));

  always_comb
    case (paddr[3:2])
      2'd0:    prdata = {16'h0, gpio_o};
      2'd1:    prdata = {16'h0, gpio_oe};
      default: prdata = {16'h0, gpio_sync};
    endcase

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      gpio_o  <= '0;
      gpio_oe <= '0;
    end else if (wr_en) begin
      if (paddr[3:2] == 2'd0) gpio_o  <= pwdata[15:0];
      if (paddr[3:2] == 2'd1) gpio_oe <= pwdata[15:0];
    end
endmodule
