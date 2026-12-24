// DRAM 타이밍 레지스터. 값을 쓰면 clk_mem 쪽으로 넘긴다.
//   0x00 {tREFI[15:0], tRFC[7:0], tRP[3:0], tRCD[3:0]}
module mc_csr (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
  output logic        cfg_valid,
  input  logic        cfg_ready,
  output logic [31:0] cfg_data
);
  logic wr_en;
  assign wr_en  = psel && penable && pwrite && pready && (paddr == 12'h000);
  assign pready = !cfg_valid;
  assign prdata = (paddr == 12'h000) ? cfg_data : '0;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      cfg_valid <= 1'b0;
      cfg_data  <= {16'd780, 8'd7, 4'd2, 4'd2};
    end else if (wr_en) begin
      cfg_valid <= 1'b1;
      cfg_data  <= pwdata;
    end else if (cfg_ready) begin
      cfg_valid <= 1'b0;
    end
endmodule
