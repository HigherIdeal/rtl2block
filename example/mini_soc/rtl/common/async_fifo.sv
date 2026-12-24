// gray 포인터 비동기 FIFO. 읽기 쪽은 rvalid일 때 rdata가 이미 나와 있다.
module async_fifo #(
  parameter int WIDTH = 32,
  parameter int AW    = 3
) (
  input  logic             wclk,
  input  logic             wrst_n,
  input  logic             wvalid,
  output logic             wready,
  input  logic [WIDTH-1:0] wdata,
  input  logic             rclk,
  input  logic             rrst_n,
  output logic             rvalid,
  input  logic             rready,
  output logic [WIDTH-1:0] rdata
);
  logic [WIDTH-1:0] mem [0:(1<<AW)-1];
  logic [AW:0] wbin, wgray, rbin, rgray, wgray_r, rgray_w, wbin_n, rbin_n;

  assign wready = (wgray != {~rgray_w[AW:AW-1], rgray_w[AW-2:0]});
  assign rvalid = (rgray != wgray_r);
  assign wbin_n = wbin + 1'b1;
  assign rbin_n = rbin + 1'b1;
  assign rdata  = mem[rbin[AW-1:0]];

  always_ff @(posedge wclk)
    if (wvalid && wready) mem[wbin[AW-1:0]] <= wdata;

  always_ff @(posedge wclk or negedge wrst_n)
    if (!wrst_n) begin
      wbin  <= '0;
      wgray <= '0;
    end else if (wvalid && wready) begin
      wbin  <= wbin_n;
      wgray <= wbin_n ^ (wbin_n >> 1);
    end

  always_ff @(posedge rclk or negedge rrst_n)
    if (!rrst_n) begin
      rbin  <= '0;
      rgray <= '0;
    end else if (rvalid && rready) begin
      rbin  <= rbin_n;
      rgray <= rbin_n ^ (rbin_n >> 1);
    end

  cdc_sync #(.WIDTH(AW+1)) u_w2r (.clk(rclk), .rst_n(rrst_n), .d(wgray), .q(wgray_r));
  cdc_sync #(.WIDTH(AW+1)) u_r2w (.clk(wclk), .rst_n(wrst_n), .d(rgray), .q(rgray_w));
endmodule
