// AXI4-Lite 크로스바. 주소 상위 4비트로 슬레이브를 고른다.
//   0x0 SRAM, 0x4 APB, 0x8 DRAM (나머지는 APB 쪽에서 SLVERR로 응답)
module axi_xbar #(parameter int NM = 2, parameter int NS = 3) (
  input  logic                 clk,
  input  logic                 rst_n,
  input  logic [NM-1:0][31:0]  m_awaddr,
  input  logic [NM-1:0]        m_awvalid,
  output logic [NM-1:0]        m_awready,
  input  logic [NM-1:0][31:0]  m_wdata,
  input  logic [NM-1:0][3:0]   m_wstrb,
  input  logic [NM-1:0]        m_wvalid,
  output logic [NM-1:0]        m_wready,
  output logic [NM-1:0][1:0]   m_bresp,
  output logic [NM-1:0]        m_bvalid,
  input  logic [NM-1:0]        m_bready,
  input  logic [NM-1:0][31:0]  m_araddr,
  input  logic [NM-1:0]        m_arvalid,
  output logic [NM-1:0]        m_arready,
  output logic [NM-1:0][31:0]  m_rdata,
  output logic [NM-1:0][1:0]   m_rresp,
  output logic [NM-1:0]        m_rvalid,
  input  logic [NM-1:0]        m_rready,
  output logic [NS-1:0][31:0]  s_awaddr,
  output logic [NS-1:0]        s_awvalid,
  input  logic [NS-1:0]        s_awready,
  output logic [NS-1:0][31:0]  s_wdata,
  output logic [NS-1:0][3:0]   s_wstrb,
  output logic [NS-1:0]        s_wvalid,
  input  logic [NS-1:0]        s_wready,
  input  logic [NS-1:0][1:0]   s_bresp,
  input  logic [NS-1:0]        s_bvalid,
  output logic [NS-1:0]        s_bready,
  output logic [NS-1:0][31:0]  s_araddr,
  output logic [NS-1:0]        s_arvalid,
  input  logic [NS-1:0]        s_arready,
  input  logic [NS-1:0][31:0]  s_rdata,
  input  logic [NS-1:0][1:0]   s_rresp,
  input  logic [NS-1:0]        s_rvalid,
  output logic [NS-1:0]        s_rready
);
  logic [NS-1:0][NM-1:0]      wr_owner, rd_owner, aw_req, ar_req;
  logic [NS-1:0][NM-1:0]      awready, wready, bvalid, arready, rvalid;
  logic [NS-1:0][1:0]         bresp, rresp;
  logic [NS-1:0][31:0]        rdata;

  for (genvar m = 0; m < NM; m++) begin : g_dec
    logic [NS-1:0] aw_sel, ar_sel;
    axi_decoder u_aw_dec (.addr(m_awaddr[m]), .sel(aw_sel));
    axi_decoder u_ar_dec (.addr(m_araddr[m]), .sel(ar_sel));

    logic wr_busy, rd_busy;
    always_comb begin
      wr_busy = 1'b0;
      rd_busy = 1'b0;
      for (int s = 0; s < NS; s++) begin
        wr_busy |= wr_owner[s][m];
        rd_busy |= rd_owner[s][m];
      end
    end
    for (genvar s = 0; s < NS; s++) begin : g_req
      assign aw_req[s][m] = m_awvalid[m] && aw_sel[s] && !wr_busy;
      assign ar_req[s][m] = m_arvalid[m] && ar_sel[s] && !rd_busy;
    end
  end

  for (genvar s = 0; s < NS; s++) begin : g_slv
    axi_wr_arb #(.N(NM)) u_wr (
      .clk(clk), .rst_n(rst_n), .req(aw_req[s]), .owner(wr_owner[s]),
      .m_awaddr(m_awaddr), .m_awready(awready[s]),
      .m_wdata(m_wdata), .m_wstrb(m_wstrb), .m_wvalid(m_wvalid), .m_wready(wready[s]),
      .m_bvalid(bvalid[s]), .m_bresp(bresp[s]), .m_bready(m_bready),
      .s_awaddr(s_awaddr[s]), .s_awvalid(s_awvalid[s]), .s_awready(s_awready[s]),
      .s_wdata(s_wdata[s]), .s_wstrb(s_wstrb[s]), .s_wvalid(s_wvalid[s]), .s_wready(s_wready[s]),
      .s_bresp(s_bresp[s]), .s_bvalid(s_bvalid[s]), .s_bready(s_bready[s]));
    axi_rd_arb #(.N(NM)) u_rd (
      .clk(clk), .rst_n(rst_n), .req(ar_req[s]), .owner(rd_owner[s]),
      .m_araddr(m_araddr), .m_arready(arready[s]),
      .m_rdata(rdata[s]), .m_rresp(rresp[s]), .m_rvalid(rvalid[s]), .m_rready(m_rready),
      .s_araddr(s_araddr[s]), .s_arvalid(s_arvalid[s]), .s_arready(s_arready[s]),
      .s_rdata(s_rdata[s]), .s_rresp(s_rresp[s]), .s_rvalid(s_rvalid[s]), .s_rready(s_rready[s]));
  end

  // 응답을 마스터별로 모은다. 마스터 하나는 한 번에 한 슬레이브에만 걸려 있다.
  always_comb begin
    m_awready = '0;
    m_wready  = '0;
    m_bvalid  = '0;
    m_bresp   = '0;
    m_arready = '0;
    m_rvalid  = '0;
    m_rresp   = '0;
    m_rdata   = '0;
    for (int s = 0; s < NS; s++)
      for (int m = 0; m < NM; m++) begin
        if (awready[s][m]) m_awready[m] = 1'b1;
        if (wready[s][m])  m_wready[m]  = 1'b1;
        if (arready[s][m]) m_arready[m] = 1'b1;
        if (bvalid[s][m]) begin
          m_bvalid[m] = 1'b1;
          m_bresp[m]  = bresp[s];
        end
        if (rvalid[s][m]) begin
          m_rvalid[m] = 1'b1;
          m_rresp[m]  = rresp[s];
          m_rdata[m]  = rdata[s];
        end
      end
  end
endmodule
