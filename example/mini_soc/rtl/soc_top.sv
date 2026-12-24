// 작은 예제 SoC
//   마스터: 외부 host, DMA
//   0x0000_0000 SRAM 16KB
//   0x4000_0000 APB: DMA(+0x0000), 타이머(+0x1000), GPIO(+0x2000), DRAM 제어기 CSR(+0x3000)
//   0x8000_0000 DRAM
module soc_top (
  input  logic        clk_sys,
  input  logic        clk_mem,
  input  logic        rst_async_n,
  input  logic [31:0] host_awaddr,
  input  logic        host_awvalid,
  output logic        host_awready,
  input  logic [31:0] host_wdata,
  input  logic [3:0]  host_wstrb,
  input  logic        host_wvalid,
  output logic        host_wready,
  output logic [1:0]  host_bresp,
  output logic        host_bvalid,
  input  logic        host_bready,
  input  logic [31:0] host_araddr,
  input  logic        host_arvalid,
  output logic        host_arready,
  output logic [31:0] host_rdata,
  output logic [1:0]  host_rresp,
  output logic        host_rvalid,
  input  logic        host_rready,
  input  logic [15:0] gpio_i,
  output logic [15:0] gpio_o,
  output logic [15:0] gpio_oe,
  output logic        irq_dma,
  output logic        irq_timer
);
  logic rst_sys_n, rst_mem_n;
  rst_sync u_rst_sys (.clk(clk_sys), .rst_async_n(rst_async_n), .rst_n(rst_sys_n));
  rst_sync u_rst_mem (.clk(clk_mem), .rst_async_n(rst_async_n), .rst_n(rst_mem_n));

  // AXI4-Lite: DMA 마스터, 슬레이브 셋(SRAM, APB 브리지, DRAM 제어기)
  logic [31:0] dma_awaddr;
  logic        dma_awvalid;
  logic        dma_awready;
  logic [31:0] dma_wdata;
  logic [3:0]  dma_wstrb;
  logic        dma_wvalid;
  logic        dma_wready;
  logic [1:0]  dma_bresp;
  logic        dma_bvalid;
  logic        dma_bready;
  logic [31:0] dma_araddr;
  logic        dma_arvalid;
  logic        dma_arready;
  logic [31:0] dma_rdata;
  logic [1:0]  dma_rresp;
  logic        dma_rvalid;
  logic        dma_rready;
  logic [31:0] sr_awaddr;
  logic        sr_awvalid;
  logic        sr_awready;
  logic [31:0] sr_wdata;
  logic [3:0]  sr_wstrb;
  logic        sr_wvalid;
  logic        sr_wready;
  logic [1:0]  sr_bresp;
  logic        sr_bvalid;
  logic        sr_bready;
  logic [31:0] sr_araddr;
  logic        sr_arvalid;
  logic        sr_arready;
  logic [31:0] sr_rdata;
  logic [1:0]  sr_rresp;
  logic        sr_rvalid;
  logic        sr_rready;
  logic [31:0] br_awaddr;
  logic        br_awvalid;
  logic        br_awready;
  logic [31:0] br_wdata;
  logic [3:0]  br_wstrb;
  logic        br_wvalid;
  logic        br_wready;
  logic [1:0]  br_bresp;
  logic        br_bvalid;
  logic        br_bready;
  logic [31:0] br_araddr;
  logic        br_arvalid;
  logic        br_arready;
  logic [31:0] br_rdata;
  logic [1:0]  br_rresp;
  logic        br_rvalid;
  logic        br_rready;
  logic [31:0] mc_awaddr;
  logic        mc_awvalid;
  logic        mc_awready;
  logic [31:0] mc_wdata;
  logic [3:0]  mc_wstrb;
  logic        mc_wvalid;
  logic        mc_wready;
  logic [1:0]  mc_bresp;
  logic        mc_bvalid;
  logic        mc_bready;
  logic [31:0] mc_araddr;
  logic        mc_arvalid;
  logic        mc_arready;
  logic [31:0] mc_rdata;
  logic [1:0]  mc_rresp;
  logic        mc_rvalid;
  logic        mc_rready;

  // APB
  logic [31:0]      paddr, pwdata, prdata;
  logic             psel, penable, pwrite, pready, pslverr;
  logic [3:0]       p_sel, p_ready;
  logic [3:0][31:0] p_rdata;

  dma_top u_dma (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .psel(p_sel[0]), .penable(penable), .pwrite(pwrite), .paddr(paddr[11:0]), .pwdata(pwdata), .prdata(p_rdata[0]), .pready(p_ready[0]),
    .m_awaddr      (dma_awaddr),
    .m_awvalid     (dma_awvalid),
    .m_awready     (dma_awready),
    .m_wdata       (dma_wdata),
    .m_wstrb       (dma_wstrb),
    .m_wvalid      (dma_wvalid),
    .m_wready      (dma_wready),
    .m_bresp       (dma_bresp),
    .m_bvalid      (dma_bvalid),
    .m_bready      (dma_bready),
    .m_araddr      (dma_araddr),
    .m_arvalid     (dma_arvalid),
    .m_arready     (dma_arready),
    .m_rdata       (dma_rdata),
    .m_rresp       (dma_rresp),
    .m_rvalid      (dma_rvalid),
    .m_rready      (dma_rready),
    .irq(irq_dma));

  axi_xbar u_xbar (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .m_awaddr  ({dma_awaddr, host_awaddr}),
    .m_awvalid ({dma_awvalid, host_awvalid}),
    .m_awready ({dma_awready, host_awready}),
    .m_wdata   ({dma_wdata, host_wdata}),
    .m_wstrb   ({dma_wstrb, host_wstrb}),
    .m_wvalid  ({dma_wvalid, host_wvalid}),
    .m_wready  ({dma_wready, host_wready}),
    .m_bresp   ({dma_bresp, host_bresp}),
    .m_bvalid  ({dma_bvalid, host_bvalid}),
    .m_bready  ({dma_bready, host_bready}),
    .m_araddr  ({dma_araddr, host_araddr}),
    .m_arvalid ({dma_arvalid, host_arvalid}),
    .m_arready ({dma_arready, host_arready}),
    .m_rdata   ({dma_rdata, host_rdata}),
    .m_rresp   ({dma_rresp, host_rresp}),
    .m_rvalid  ({dma_rvalid, host_rvalid}),
    .m_rready  ({dma_rready, host_rready}),
    .s_awaddr  ({mc_awaddr, br_awaddr, sr_awaddr}),
    .s_awvalid ({mc_awvalid, br_awvalid, sr_awvalid}),
    .s_awready ({mc_awready, br_awready, sr_awready}),
    .s_wdata   ({mc_wdata, br_wdata, sr_wdata}),
    .s_wstrb   ({mc_wstrb, br_wstrb, sr_wstrb}),
    .s_wvalid  ({mc_wvalid, br_wvalid, sr_wvalid}),
    .s_wready  ({mc_wready, br_wready, sr_wready}),
    .s_bresp   ({mc_bresp, br_bresp, sr_bresp}),
    .s_bvalid  ({mc_bvalid, br_bvalid, sr_bvalid}),
    .s_bready  ({mc_bready, br_bready, sr_bready}),
    .s_araddr  ({mc_araddr, br_araddr, sr_araddr}),
    .s_arvalid ({mc_arvalid, br_arvalid, sr_arvalid}),
    .s_arready ({mc_arready, br_arready, sr_arready}),
    .s_rdata   ({mc_rdata, br_rdata, sr_rdata}),
    .s_rresp   ({mc_rresp, br_rresp, sr_rresp}),
    .s_rvalid  ({mc_rvalid, br_rvalid, sr_rvalid}),
    .s_rready  ({mc_rready, br_rready, sr_rready}));

  // SRAM
  logic        sram_ce, sram_we;
  logic [3:0]  sram_be;
  logic [11:0] sram_addr;
  logic [31:0] sram_wdata, sram_rdata;

  axi_sram_ctrl u_sram_ctrl (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .s_awaddr      (sr_awaddr),
    .s_awvalid     (sr_awvalid),
    .s_awready     (sr_awready),
    .s_wdata       (sr_wdata),
    .s_wstrb       (sr_wstrb),
    .s_wvalid      (sr_wvalid),
    .s_wready      (sr_wready),
    .s_bresp       (sr_bresp),
    .s_bvalid      (sr_bvalid),
    .s_bready      (sr_bready),
    .s_araddr      (sr_araddr),
    .s_arvalid     (sr_arvalid),
    .s_arready     (sr_arready),
    .s_rdata       (sr_rdata),
    .s_rresp       (sr_rresp),
    .s_rvalid      (sr_rvalid),
    .s_rready      (sr_rready),
    .mem_ce(sram_ce), .mem_we(sram_we), .mem_be(sram_be), .mem_addr(sram_addr), .mem_wdata(sram_wdata), .mem_rdata(sram_rdata));
  sram_array u_sram (
    .clk(clk_sys), .ce(sram_ce), .we(sram_we), .be(sram_be), .addr(sram_addr), .wdata(sram_wdata), .rdata(sram_rdata));

  // APB 주변장치
  axi2apb_bridge u_axi2apb (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .s_awaddr      (br_awaddr),
    .s_awvalid     (br_awvalid),
    .s_awready     (br_awready),
    .s_wdata       (br_wdata),
    .s_wstrb       (br_wstrb),
    .s_wvalid      (br_wvalid),
    .s_wready      (br_wready),
    .s_bresp       (br_bresp),
    .s_bvalid      (br_bvalid),
    .s_bready      (br_bready),
    .s_araddr      (br_araddr),
    .s_arvalid     (br_arvalid),
    .s_arready     (br_arready),
    .s_rdata       (br_rdata),
    .s_rresp       (br_rresp),
    .s_rvalid      (br_rvalid),
    .s_rready      (br_rready),
    .paddr(paddr), .psel(psel), .penable(penable), .pwrite(pwrite), .pwdata(pwdata),
    .prdata(prdata), .pready(pready), .pslverr(pslverr));
  apb_decoder u_apb_dec (
    .paddr(paddr), .psel(psel), .penable(penable), .prdata(prdata), .pready(pready), .pslverr(pslverr),
    .s_psel(p_sel), .s_prdata(p_rdata), .s_pready(p_ready));
  apb_timer u_timer (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .psel(p_sel[1]), .penable(penable), .pwrite(pwrite), .paddr(paddr[11:0]), .pwdata(pwdata), .prdata(p_rdata[1]), .pready(p_ready[1]),
    .irq(irq_timer));
  apb_gpio u_gpio (
    .clk(clk_sys), .rst_n(rst_sys_n),
    .psel(p_sel[2]), .penable(penable), .pwrite(pwrite), .paddr(paddr[11:0]), .pwdata(pwdata), .prdata(p_rdata[2]), .pready(p_ready[2]),
    .gpio_i(gpio_i), .gpio_o(gpio_o), .gpio_oe(gpio_oe));

  // DRAM
  logic        dram_ck, dram_cke, dram_cs_n, dram_ras_n, dram_cas_n, dram_we_n;
  logic [1:0]  dram_ba;
  logic [12:0] dram_a;
  logic [3:0]  dram_dqm;
  wire  [31:0] dram_dq;

  memctrl_top u_memctrl (
    .clk_sys(clk_sys), .rst_sys_n(rst_sys_n), .clk_mem(clk_mem), .rst_mem_n(rst_mem_n),
    .s_awaddr      (mc_awaddr),
    .s_awvalid     (mc_awvalid),
    .s_awready     (mc_awready),
    .s_wdata       (mc_wdata),
    .s_wstrb       (mc_wstrb),
    .s_wvalid      (mc_wvalid),
    .s_wready      (mc_wready),
    .s_bresp       (mc_bresp),
    .s_bvalid      (mc_bvalid),
    .s_bready      (mc_bready),
    .s_araddr      (mc_araddr),
    .s_arvalid     (mc_arvalid),
    .s_arready     (mc_arready),
    .s_rdata       (mc_rdata),
    .s_rresp       (mc_rresp),
    .s_rvalid      (mc_rvalid),
    .s_rready      (mc_rready),
    .psel(p_sel[3]), .penable(penable), .pwrite(pwrite), .paddr(paddr[11:0]), .pwdata(pwdata), .prdata(p_rdata[3]), .pready(p_ready[3]),
    .dram_ck(dram_ck), .dram_cke(dram_cke), .dram_cs_n(dram_cs_n), .dram_ras_n(dram_ras_n), .dram_cas_n(dram_cas_n),
    .dram_we_n(dram_we_n), .dram_ba(dram_ba), .dram_a(dram_a), .dram_dqm(dram_dqm), .dram_dq(dram_dq));
  DRAM_SDR_X32 u_dram (
    .CK(dram_ck), .CKE(dram_cke), .CSn(dram_cs_n), .RASn(dram_ras_n), .CASn(dram_cas_n), .WEn(dram_we_n),
    .BA(dram_ba), .A(dram_a), .DQM(dram_dqm), .DQ(dram_dq));
endmodule
