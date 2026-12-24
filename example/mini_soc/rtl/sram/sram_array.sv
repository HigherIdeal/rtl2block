// 16KB SRAM: 뱅크 4개, 뱅크마다 1024x16 매크로 2개
module sram_array (
  input  logic        clk,
  input  logic        ce,
  input  logic        we,
  input  logic [3:0]  be,
  input  logic [11:0] addr,
  input  logic [31:0] wdata,
  output logic [31:0] rdata
);
  logic [3:0][31:0] bank_q;
  logic [1:0]       bank_r;

  always_ff @(posedge clk) if (ce) bank_r <= addr[11:10];
  assign rdata = bank_q[bank_r];

  for (genvar b = 0; b < 4; b++) begin : g_bank
    sram_bank u_bank (
      .clk(clk), .ce(ce && addr[11:10] == b), .we(we), .be(be),
      .addr(addr[9:0]), .wdata(wdata), .rdata(bank_q[b]));
  end
endmodule
