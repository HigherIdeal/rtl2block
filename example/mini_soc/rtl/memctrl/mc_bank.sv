// 뱅크 하나의 열린 행을 기억한다.
module mc_bank (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [12:0] row,
  input  logic        activate,
  input  logic        precharge,
  output logic        open,
  output logic        hit
);
  logic [12:0] open_row;
  assign hit = open && (open_row == row);

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      open     <= 1'b0;
      open_row <= '0;
    end else if (precharge) begin
      open <= 1'b0;
    end else if (activate) begin
      open     <= 1'b1;
      open_row <= row;
    end
endmodule
