module mc_refresh (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [15:0] interval,
  output logic        req,
  input  logic        ack
);
  logic [15:0] cnt;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      cnt <= '0;
      req <= 1'b0;
    end else begin
      if (cnt >= interval) begin
        cnt <= '0;
        req <= 1'b1;
      end else begin
        cnt <= cnt + 16'd1;
        if (ack) req <= 1'b0;
      end
    end
endmodule
