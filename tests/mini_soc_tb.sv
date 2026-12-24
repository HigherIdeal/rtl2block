// example/mini_soc 동작 확인. tests/mini_soc.sh로 실행한다.
`timescale 1ns/1ps
module mini_soc_tb;
  logic clk_sys = 0, clk_mem = 0, rst_n = 0;
  always #5   clk_sys = ~clk_sys;
  always #3.7 clk_mem = ~clk_mem;

  logic [31:0] awaddr, wdata, araddr, rdata;
  logic [3:0]  wstrb;
  logic [1:0]  bresp, rresp;
  logic awvalid = 0, awready, wvalid = 0, wready, bvalid, bready = 0, arvalid = 0, arready, rvalid, rready = 0;
  logic [15:0] gpio_i = 16'h1234, gpio_o, gpio_oe;
  logic irq_dma, irq_timer;
  int errors = 0;

  soc_top dut (.clk_sys(clk_sys), .clk_mem(clk_mem), .rst_async_n(rst_n),
    .host_awaddr(awaddr), .host_awvalid(awvalid), .host_awready(awready), .host_wdata(wdata), .host_wstrb(wstrb), .host_wvalid(wvalid), .host_wready(wready),
    .host_bresp(bresp), .host_bvalid(bvalid), .host_bready(bready), .host_araddr(araddr), .host_arvalid(arvalid), .host_arready(arready),
    .host_rdata(rdata), .host_rresp(rresp), .host_rvalid(rvalid), .host_rready(rready),
    .gpio_i(gpio_i), .gpio_o(gpio_o), .gpio_oe(gpio_oe), .irq_dma(irq_dma), .irq_timer(irq_timer));

  task wr(input [31:0] a, input [31:0] d, input [3:0] be, input [1:0] exp);
    logic aw, w;
    @(negedge clk_sys); awaddr = a; wdata = d; wstrb = be; awvalid = 1; wvalid = 1; aw = 0; w = 0;
    while (!(aw && w)) begin
      @(posedge clk_sys); if (awready && awvalid) aw = 1; if (wready && wvalid) w = 1;
      @(negedge clk_sys); awvalid = !aw; wvalid = !w;
    end
    bready = 1; @(posedge clk_sys); while (!bvalid) @(posedge clk_sys);
    if (bresp !== exp) begin errors++; $display("bresp %h: %b", a, bresp); end
    @(negedge clk_sys); bready = 0;
  endtask
  task rd(input [31:0] a, input [31:0] exp, input [1:0] rs);
    @(negedge clk_sys); araddr = a; arvalid = 1; @(posedge clk_sys); while (!arready) @(posedge clk_sys);
    @(negedge clk_sys); arvalid = 0; rready = 1; @(posedge clk_sys); while (!rvalid) @(posedge clk_sys);
    if (rresp !== rs || (rs == 0 && rdata !== exp)) begin errors++; $display("read %h: %h, expected %h (rresp %b)", a, rdata, exp, rresp); end
    @(negedge clk_sys); rready = 0;
  endtask
  function [31:0] pat(input int i); pat = 32'hA5000000 ^ (i * 32'h01010203); endfunction

  initial begin
    #100 rst_n = 1; #100;
    // SRAM: 뱅크 넷과 바이트 쓰기
    for (int i = 0; i < 16; i++) wr(i * 32'h404, pat(i), 4'hF, 0);
    for (int i = 0; i < 16; i++) rd(i * 32'h404, pat(i), 0);
    wr(32'h0, 32'hFFFF_FF77, 4'h1, 0); rd(32'h0, {24'(pat(0) >> 8), 8'h77}, 0);
    // DRAM: 타이밍 레지스터를 바꾼 뒤 네 뱅크, 여러 행
    wr(32'h4000_3000, {16'd300, 8'd9, 4'd3, 4'd3}, 4'hF, 0); rd(32'h4000_3000, {16'd300, 8'd9, 4'd3, 4'd3}, 0);
    for (int i = 0; i < 40; i++) wr(32'h8000_0000 + i * 32'hA04, pat(100 + i), 4'hF, 0);
    for (int i = 0; i < 40; i++) rd(32'h8000_0000 + i * 32'hA04, pat(100 + i), 0);
    // DMA: SRAM -> DRAM 21워드, 도는 동안 host도 접근
    for (int i = 0; i < 21; i++) wr(32'h2900 + 4 * i, pat(200 + i), 4'hF, 0);
    wr(32'h4000_0000, 32'h2900, 4'hF, 0); wr(32'h4000_0004, 32'h8000_4000, 4'hF, 0); wr(32'h4000_0008, 21, 4'hF, 0); wr(32'h4000_000C, 1, 4'hF, 0);
    for (int i = 0; i < 10; i++) rd(32'h404 * (i + 1), pat(i + 1), 0);
    wait (irq_dma);
    for (int i = 0; i < 21; i++) rd(32'h8000_4000 + 4 * i, pat(200 + i), 0);
    // 주변장치와 잘못된 주소
    wr(32'h4000_2000, 32'h55AA, 4'hF, 0); rd(32'h4000_2008, 32'h1234, 0); if (gpio_o !== 16'h55AA) begin errors++; $display("gpio %h", gpio_o); end
    wr(32'h4000_1004, 50, 4'hF, 0); wr(32'h4000_1000, 1, 4'hF, 0); wait (irq_timer);
    rd(32'h4000_9000, 0, 2'b10); wr(32'h5000_0000, 0, 4'hF, 2'b10);
    if (dut.u_dram.errors != 0) begin errors++; $display("DRAM protocol errors: %0d", dut.u_dram.errors); end
    if (dut.u_dram.refreshes < 5) begin errors++; $display("refreshes: %0d", dut.u_dram.refreshes); end
    $display("%s (errors %0d, refreshes %0d, %0t)", errors != 0 ? "FAIL" : "PASS", errors, dut.u_dram.refreshes, $time);
    $finish;
  end
  initial begin #2_000_000 $display("FAIL timeout"); $finish; end
endmodule
