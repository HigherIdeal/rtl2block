//   0x00 SRC, 0x04 DST, 0x08 LEN(워드 수), 0x0C CTRL[0]=시작 / STATUS{done, busy}
module dma_regs (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
  output logic        start,
  output logic [31:0] src,
  output logic [31:0] dst,
  output logic [15:0] len,
  input  logic        busy,
  input  logic        done,
  output logic        irq
);
  logic wr_en;
  assign wr_en  = psel && penable && pwrite;
  assign pready = 1'b1;

  always_comb
    case (paddr[3:2])
      2'd0:    prdata = src;
      2'd1:    prdata = dst;
      2'd2:    prdata = {16'h0, len};
      default: prdata = {30'h0, irq, busy};
    endcase

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      src   <= '0;
      dst   <= '0;
      len   <= '0;
      start <= 1'b0;
      irq   <= 1'b0;
    end else begin
      start <= wr_en && paddr[3:2] == 2'd3 && pwdata[0] && !busy;
      if (done) irq <= 1'b1;
      else if (wr_en && paddr[3:2] == 2'd3) irq <= 1'b0;
      if (wr_en && !busy)
        case (paddr[3:2])
          2'd0:    src <= pwdata;
          2'd1:    dst <= pwdata;
          2'd2:    len <= pwdata[15:0];
          default: ;
        endcase
    end
endmodule
