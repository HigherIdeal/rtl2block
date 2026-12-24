// 메모리 간 복사 DMA. APB로 설정하고 AXI4-Lite 마스터로 옮긴다.
module dma_top (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
  output logic [31:0] m_awaddr,
  output logic        m_awvalid,
  input  logic        m_awready,
  output logic [31:0] m_wdata,
  output logic [3:0]  m_wstrb,
  output logic        m_wvalid,
  input  logic        m_wready,
  input  logic [1:0]  m_bresp,
  input  logic        m_bvalid,
  output logic        m_bready,
  output logic [31:0] m_araddr,
  output logic        m_arvalid,
  input  logic        m_arready,
  input  logic [31:0] m_rdata,
  input  logic [1:0]  m_rresp,
  input  logic        m_rvalid,
  output logic        m_rready,
  output logic        irq
);
  logic        start, busy, done;
  logic [31:0] src, dst;
  logic [15:0] len;
  logic        push, pop;
  logic [31:0] fifo_dout;
  logic [3:0]  fifo_count;

  dma_regs u_regs (
    .clk(clk), .rst_n(rst_n),
    .psel(psel), .penable(penable), .pwrite(pwrite), .paddr(paddr), .pwdata(pwdata), .prdata(prdata), .pready(pready),
    .start(start), .src(src), .dst(dst), .len(len), .busy(busy), .done(done), .irq(irq));

  dma_ctrl u_ctrl (
    .clk(clk), .rst_n(rst_n),
    .start(start), .src(src), .dst(dst), .len(len), .busy(busy), .done(done),
    .fifo_push(push), .fifo_pop(pop), .fifo_count(fifo_count),
    .araddr(m_araddr), .arvalid(m_arvalid), .arready(m_arready), .rvalid(m_rvalid), .rready(m_rready),
    .awaddr(m_awaddr), .awvalid(m_awvalid), .awready(m_awready), .wvalid(m_wvalid), .wready(m_wready),
    .bvalid(m_bvalid), .bready(m_bready));

  sync_fifo #(.WIDTH(32), .AW(3)) u_data_fifo (
    .clk(clk), .rst_n(rst_n), .push(push), .din(m_rdata), .pop(pop), .dout(fifo_dout),
    .count(fifo_count), .full(), .empty());

  assign m_wdata = fifo_dout;
  assign m_wstrb = 4'hF;
endmodule
