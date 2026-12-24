// 외부 SDR DRAM(4뱅크, x32). 내부는 블랙박스이고, 시뮬레이션할 때만 SIM_MODEL로 간이 모델을 켠다.
(* blackbox *)
module DRAM_SDR_X32 (
  input  wire        CK,
  input  wire        CKE,
  input  wire        CSn,
  input  wire        RASn,
  input  wire        CASn,
  input  wire        WEn,
  input  wire [1:0]  BA,
  input  wire [12:0] A,
  input  wire [3:0]  DQM,
  inout  wire [31:0] DQ
);
`ifdef SIM_MODEL
  // CL=3. 행 주소는 아래 4비트만 저장한다.
  reg [31:0] mem [0:32767];
  reg [12:0] row [0:3];
  reg [3:0]  open;
  reg [31:0] q0, q1, q2;
  reg [2:0]  v;
  integer    errors, refreshes;
  initial begin open = 0; v = 0; errors = 0; refreshes = 0; end
  wire [14:0] idx = {BA, row[BA][3:0], A[8:0]};
  assign DQ = v[2] ? q2 : 32'bz;
  always @(posedge CK) begin
    v <= {v[1:0], 1'b0}; q1 <= q0; q2 <= q1;
    if (CKE && !CSn)
      case ({RASn, CASn, WEn})
        3'b011: begin if (open[BA]) errors = errors + 1; open[BA] <= 1; row[BA] <= A; end
        3'b010: if (A[10]) open <= 0; else open[BA] <= 0;
        3'b001: begin if (|open) errors = errors + 1; refreshes = refreshes + 1; end
        3'b101: begin if (!open[BA]) errors = errors + 1; q0 <= mem[idx]; v[0] <= 1; end
        3'b100: begin
          if (!open[BA]) errors = errors + 1;
          if (!DQM[0]) mem[idx][7:0]   <= DQ[7:0];
          if (!DQM[1]) mem[idx][15:8]  <= DQ[15:8];
          if (!DQM[2]) mem[idx][23:16] <= DQ[23:16];
          if (!DQM[3]) mem[idx][31:24] <= DQ[31:24];
        end
        default: ;
      endcase
  end
`endif
endmodule
