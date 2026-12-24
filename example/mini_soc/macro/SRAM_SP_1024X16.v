// 단일 포트 SRAM 하드 매크로. 내부는 블랙박스이고, 시뮬레이션할 때만 SIM_MODEL로 동작 모델을 켠다.
(* blackbox *)
module SRAM_SP_1024X16 (
  input  wire        CLK,
  input  wire        CEN,
  input  wire        WEN,
  input  wire [1:0]  BWEN,
  input  wire [9:0]  A,
  input  wire [15:0] D,
  output wire [15:0] Q
);
`ifdef SIM_MODEL
  reg [15:0] mem [0:1023];
  reg [15:0] q_r;
  assign Q = q_r;
  always @(posedge CLK)
    if (!CEN) begin
      if (WEN) q_r <= mem[A];
      else begin
        if (!BWEN[0]) mem[A][7:0]  <= D[7:0];
        if (!BWEN[1]) mem[A][15:8] <= D[15:8];
      end
    end
`endif
endmodule
