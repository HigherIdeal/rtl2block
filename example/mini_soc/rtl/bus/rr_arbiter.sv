// 라운드 로빈 중재기. 최근에 이긴 요청이 가장 낮은 순위가 된다.
module rr_arbiter #(parameter int N = 2, parameter int IW = 1) (
  input  logic          clk,
  input  logic          rst_n,
  input  logic [N-1:0]  req,
  input  logic          take,
  output logic          valid,
  output logic [IW-1:0] index
);
  logic [IW-1:0] last;

  assign valid = |req;

  always_comb begin
    index = '0;
    for (int i = N; i >= 1; i--)
      if (req[(int'(last) + i) % N]) index = IW'((int'(last) + i) % N);
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n)             last <= '0;
    else if (take && valid) last <= index;
endmodule
