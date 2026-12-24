// SDR DRAM 제어기. AXI와 CSR은 clk_sys, 스케줄러와 PHY는 clk_mem에서 돈다.
module memctrl_top (
  input  logic        clk_sys,
  input  logic        rst_sys_n,
  input  logic        clk_mem,
  input  logic        rst_mem_n,
  input  logic [31:0] s_awaddr,
  input  logic        s_awvalid,
  output logic        s_awready,
  input  logic [31:0] s_wdata,
  input  logic [3:0]  s_wstrb,
  input  logic        s_wvalid,
  output logic        s_wready,
  output logic [1:0]  s_bresp,
  output logic        s_bvalid,
  input  logic        s_bready,
  input  logic [31:0] s_araddr,
  input  logic        s_arvalid,
  output logic        s_arready,
  output logic [31:0] s_rdata,
  output logic [1:0]  s_rresp,
  output logic        s_rvalid,
  input  logic        s_rready,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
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
  localparam int CMD_W = 65;  // {write, word address[27:0], strobe, data}
  localparam int RSP_W = 33;  // {write ack, data}

  logic             cmd_valid, cmd_ready, req_valid, req_ready;
  logic [CMD_W-1:0] cmd_data, req_data;
  logic             ack_valid, rsp_valid, rsp_ready;
  logic [RSP_W-1:0] ack_data, rsp_data;
  logic             cfg_valid, cfg_ready, cfg_mem_valid;
  logic [31:0]      cfg_data, cfg_mem;
  logic [2:0]       phy_cmd;
  logic [1:0]       phy_ba;
  logic [12:0]      phy_addr;
  logic             phy_wr, phy_rd, phy_rvalid;
  logic [31:0]      phy_wdata, phy_rdata;
  logic [3:0]       phy_wstrb;

  mc_axi_if u_axi_if (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .s_awaddr      (s_awaddr),
    .s_awvalid     (s_awvalid),
    .s_awready     (s_awready),
    .s_wdata       (s_wdata),
    .s_wstrb       (s_wstrb),
    .s_wvalid      (s_wvalid),
    .s_wready      (s_wready),
    .s_bresp       (s_bresp),
    .s_bvalid      (s_bvalid),
    .s_bready      (s_bready),
    .s_araddr      (s_araddr),
    .s_arvalid     (s_arvalid),
    .s_arready     (s_arready),
    .s_rdata       (s_rdata),
    .s_rresp       (s_rresp),
    .s_rvalid      (s_rvalid),
    .s_rready      (s_rready),
    .cmd_valid(cmd_valid), .cmd_ready(cmd_ready), .cmd_data(cmd_data),
    .rsp_valid(rsp_valid), .rsp_ready(rsp_ready), .rsp_data(rsp_data));

  mc_csr u_csr (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .psel(psel), .penable(penable), .pwrite(pwrite), .paddr(paddr), .pwdata(pwdata), .prdata(prdata), .pready(pready),
    .cfg_valid(cfg_valid), .cfg_ready(cfg_ready), .cfg_data(cfg_data));

  // clk_sys <-> clk_mem
  async_fifo #(.WIDTH(CMD_W)) u_cmd_fifo (
    .wclk(clk_sys), .wrst_n(rst_sys_n), .wvalid(cmd_valid), .wready(cmd_ready), .wdata(cmd_data),
    .rclk(clk_mem), .rrst_n(rst_mem_n), .rvalid(req_valid), .rready(req_ready), .rdata(req_data));
  async_fifo #(.WIDTH(RSP_W)) u_rsp_fifo (
    .wclk(clk_mem), .wrst_n(rst_mem_n), .wvalid(ack_valid), .wready(), .wdata(ack_data),
    .rclk(clk_sys), .rrst_n(rst_sys_n), .rvalid(rsp_valid), .rready(rsp_ready), .rdata(rsp_data));
  cdc_handshake #(.WIDTH(32)) u_cfg_cdc (
    .src_clk(clk_sys), .src_rst_n(rst_sys_n), .src_valid(cfg_valid), .src_ready(cfg_ready), .src_data(cfg_data),
    .dst_clk(clk_mem), .dst_rst_n(rst_mem_n), .dst_valid(cfg_mem_valid), .dst_data(cfg_mem));

  mc_sched u_sched (
    .clk(clk_mem), .rst_n(rst_mem_n), .cfg_valid(cfg_mem_valid), .cfg_data(cfg_mem),
    .req_valid(req_valid), .req_ready(req_ready), .req_data(req_data),
    .rsp_valid(ack_valid), .rsp_data(ack_data),
    .phy_cmd(phy_cmd), .phy_ba(phy_ba), .phy_addr(phy_addr), .phy_wr(phy_wr), .phy_rd(phy_rd),
    .phy_wdata(phy_wdata), .phy_wstrb(phy_wstrb), .phy_rvalid(phy_rvalid), .phy_rdata(phy_rdata));

  mc_phy u_phy (
    .clk(clk_mem), .rst_n(rst_mem_n),
    .cmd(phy_cmd), .ba(phy_ba), .addr(phy_addr), .wr(phy_wr), .rd(phy_rd),
    .wdata(phy_wdata), .wstrb(phy_wstrb), .rvalid(phy_rvalid), .rdata(phy_rdata),
    .dram_ck(dram_ck), .dram_cke(dram_cke), .dram_cs_n(dram_cs_n), .dram_ras_n(dram_ras_n), .dram_cas_n(dram_cas_n),
    .dram_we_n(dram_we_n), .dram_ba(dram_ba), .dram_a(dram_a), .dram_dqm(dram_dqm), .dram_dq(dram_dq));
endmodule
