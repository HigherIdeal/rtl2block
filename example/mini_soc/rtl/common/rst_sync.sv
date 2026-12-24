// 비동기 assert, 동기 deassert 리셋
module rst_sync (
  input  logic clk,
  input  logic rst_async_n,
  output logic rst_n
);
  logic meta;
  always_ff @(posedge clk or negedge rst_async_n)
    if (!rst_async_n) {rst_n, meta} <= 2'b00;
    else              {rst_n, meta} <= {meta, 1'b1};
endmodule
