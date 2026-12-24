// 2단 동기화기. 여러 비트는 gray 코드처럼 한 번에 한 비트만 바뀌는 값에만 쓴다.
module cdc_sync #(parameter int WIDTH = 1) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic [WIDTH-1:0] d,
  output logic [WIDTH-1:0] q
);
  logic [WIDTH-1:0] meta;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) {q, meta} <= '0;
    else        {q, meta} <= {meta, d};
endmodule
