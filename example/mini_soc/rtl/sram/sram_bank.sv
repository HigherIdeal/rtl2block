module sram_bank (
  input  logic        clk,
  input  logic        ce,
  input  logic        we,
  input  logic [3:0]  be,
  input  logic [9:0]  addr,
  input  logic [31:0] wdata,
  output logic [31:0] rdata
);
  SRAM_SP_1024X16 u_lo (.CLK(clk), .CEN(!ce), .WEN(!we), .BWEN(~be[1:0]), .A(addr), .D(wdata[15:0]),  .Q(rdata[15:0]));
  SRAM_SP_1024X16 u_hi (.CLK(clk), .CEN(!ce), .WEN(!we), .BWEN(~be[3:2]), .A(addr), .D(wdata[31:16]), .Q(rdata[31:16]));
endmodule
