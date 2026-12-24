// APB 주소 디코더와 응답 mux. 4KB마다 주변장치 하나.
module apb_decoder #(parameter int N = 4) (
  input  logic [31:0]        paddr,
  input  logic               psel,
  input  logic               penable,
  output logic [31:0]        prdata,
  output logic               pready,
  output logic               pslverr,
  output logic [N-1:0]       s_psel,
  input  logic [N-1:0][31:0] s_prdata,
  input  logic [N-1:0]       s_pready
);
  logic hit;
  assign hit = (paddr[31:28] == 4'h4) && (paddr[27:12] < 16'(N));

  always_comb begin
    s_psel  = '0;
    prdata  = '0;
    pready  = 1'b1;
    pslverr = psel && penable && !hit;
    for (int i = 0; i < N; i++)
      if (hit && paddr[27:12] == 16'(i)) begin
        s_psel[i] = psel;
        prdata    = s_prdata[i];
        pready    = s_pready[i];
      end
  end
endmodule
