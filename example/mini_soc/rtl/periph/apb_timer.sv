//   0x00 CTRL[0]=enable, 0x04 LOAD, 0x08 COUNT, 0x0C 아무 값이나 쓰면 irq 해제
module apb_timer (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        psel,
  input  logic        penable,
  input  logic        pwrite,
  input  logic [11:0] paddr,
  input  logic [31:0] pwdata,
  output logic [31:0] prdata,
  output logic        pready,
  output logic        irq
);
  logic        en, wr_en;
  logic [31:0] load, count;
  assign wr_en  = psel && penable && pwrite;
  assign pready = 1'b1;

  always_comb
    case (paddr[3:2])
      2'd0:    prdata = {31'h0, en};
      2'd1:    prdata = load;
      2'd2:    prdata = count;
      default: prdata = {31'h0, irq};
    endcase

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      en    <= 1'b0;
      load  <= '1;
      count <= '0;
      irq   <= 1'b0;
    end else begin
      if (wr_en && paddr[3:2] == 2'd0) en   <= pwdata[0];
      if (wr_en && paddr[3:2] == 2'd1) load <= pwdata;
      if (!en)                count <= '0;
      else if (count == load) count <= '0;
      else                    count <= count + 32'd1;
      if (en && count == load)              irq <= 1'b1;
      else if (wr_en && paddr[3:2] == 2'd3) irq <= 1'b0;
    end
endmodule
