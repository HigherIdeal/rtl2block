// 토글 방식 req/ack로 여러 비트 설정값을 다른 클럭으로 넘긴다.
module cdc_handshake #(parameter int WIDTH = 32) (
  input  logic             src_clk,
  input  logic             src_rst_n,
  input  logic             src_valid,
  output logic             src_ready,
  input  logic [WIDTH-1:0] src_data,
  input  logic             dst_clk,
  input  logic             dst_rst_n,
  output logic             dst_valid,
  output logic [WIDTH-1:0] dst_data
);
  logic req_tgl, ack_tgl, req_sync, ack_sync;
  logic [WIDTH-1:0] hold;

  assign src_ready = (req_tgl == ack_sync);

  always_ff @(posedge src_clk or negedge src_rst_n)
    if (!src_rst_n) begin
      req_tgl <= 1'b0;
      hold    <= '0;
    end else if (src_valid && src_ready) begin
      req_tgl <= ~req_tgl;
      hold    <= src_data;
    end

  cdc_sync u_req_sync (.clk(dst_clk), .rst_n(dst_rst_n), .d(req_tgl), .q(req_sync));
  cdc_sync u_ack_sync (.clk(src_clk), .rst_n(src_rst_n), .d(ack_tgl), .q(ack_sync));

  always_ff @(posedge dst_clk or negedge dst_rst_n)
    if (!dst_rst_n) begin
      ack_tgl   <= 1'b0;
      dst_valid <= 1'b0;
      dst_data  <= '0;
    end else begin
      dst_valid <= (req_sync != ack_tgl);
      if (req_sync != ack_tgl) begin
        ack_tgl  <= req_sync;
        dst_data <= hold;
      end
    end
endmodule
