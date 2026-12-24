module axi_decoder (
  input  logic [31:0] addr,
  output logic [2:0]  sel
);
  always_comb
    case (addr[31:28])
      4'h0:    sel = 3'b001;  // SRAM
      4'h8:    sel = 3'b100;  // DRAM
      default: sel = 3'b010;  // APB
    endcase
endmodule
