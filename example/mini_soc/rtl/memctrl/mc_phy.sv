// DRAM 핀 출력 레지스터와 읽기 데이터 수집
module mc_phy #(parameter int CL = 3) (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [2:0]  cmd,
  input  logic [1:0]  ba,
  input  logic [12:0] addr,
  input  logic        wr,
  input  logic        rd,
  input  logic [31:0] wdata,
  input  logic [3:0]  wstrb,
  output logic        rvalid,
  output logic [31:0] rdata,
  output logic        dram_ck,
  output logic        dram_cke,
  output logic        dram_cs_n,
  output logic        dram_ras_n,
  output logic        dram_cas_n,
  output logic        dram_we_n,
  output logic [1:0]  dram_ba,
  output logic [12:0] dram_a,
  output logic [3:0]  dram_dqm,
  inout  wire  [31:0] dram_dq
);
  logic [31:0] dq_out;
  logic        dq_oe;
  logic [CL:0] rd_pipe;

  assign dram_ck = clk;
  assign dram_dq = dq_oe ? dq_out : 'z;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      dram_cke   <= 1'b0;
      dram_cs_n  <= 1'b1;
      {dram_ras_n, dram_cas_n, dram_we_n} <= 3'b111;
      dram_ba    <= '0;
      dram_a     <= '0;
      dram_dqm   <= '1;
      dq_out     <= '0;
      dq_oe      <= 1'b0;
      rd_pipe    <= '0;
      rvalid     <= 1'b0;
      rdata      <= '0;
    end else begin
      dram_cke   <= 1'b1;
      dram_cs_n  <= (cmd == 3'b111);
      {dram_ras_n, dram_cas_n, dram_we_n} <= cmd;
      dram_ba    <= ba;
      dram_a     <= addr;
      dram_dqm   <= wr ? ~wstrb : '0;
      dq_out     <= wdata;
      dq_oe      <= wr;
      rd_pipe    <= {rd_pipe[CL-1:0], rd};
      rvalid     <= rd_pipe[CL];
      if (rd_pipe[CL]) rdata <= dram_dq;
    end
endmodule
