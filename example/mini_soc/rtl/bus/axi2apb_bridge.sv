// AXI4-Lite 슬레이브를 APB 마스터로 바꾼다.
module axi2apb_bridge (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [31:0] s_awaddr,
  input  logic        s_awvalid,
  output logic        s_awready,
  input  logic [31:0] s_wdata,
  input  logic [3:0]  s_wstrb,
  input  logic        s_wvalid,
  output logic        s_wready,
  output logic [1:0]  s_bresp,
  output logic        s_bvalid,
  input  logic        s_bready,
  input  logic [31:0] s_araddr,
  input  logic        s_arvalid,
  output logic        s_arready,
  output logic [31:0] s_rdata,
  output logic [1:0]  s_rresp,
  output logic        s_rvalid,
  input  logic        s_rready,
  output logic [31:0] paddr,
  output logic        psel,
  output logic        penable,
  output logic        pwrite,
  output logic [31:0] pwdata,
  input  logic [31:0] prdata,
  input  logic        pready,
  input  logic        pslverr
);
  typedef enum logic [2:0] {BR_IDLE, BR_SETUP, BR_ACCESS, BR_BRESP, BR_RRESP} state_t;
  state_t state, state_nxt;

  logic wr_req, rd_req;
  assign wr_req = s_awvalid && s_wvalid;
  assign rd_req = s_arvalid && !wr_req;

  assign s_awready = (state == BR_IDLE) && wr_req;
  assign s_wready  = (state == BR_IDLE) && wr_req;
  assign s_arready = (state == BR_IDLE) && rd_req;
  assign s_bvalid  = (state == BR_BRESP);
  assign s_rvalid  = (state == BR_RRESP);
  assign psel      = (state == BR_SETUP) || (state == BR_ACCESS);
  assign penable   = (state == BR_ACCESS);

  always_comb begin
    state_nxt = state;
    case (state)
      BR_IDLE:   if (wr_req || rd_req) state_nxt = BR_SETUP;
      BR_SETUP:  state_nxt = BR_ACCESS;
      BR_ACCESS: if (pready) state_nxt = pwrite ? BR_BRESP : BR_RRESP;
      BR_BRESP:  if (s_bready) state_nxt = BR_IDLE;
      BR_RRESP:  if (s_rready) state_nxt = BR_IDLE;
      default:   state_nxt = BR_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state   <= BR_IDLE;
      paddr   <= '0;
      pwrite  <= 1'b0;
      pwdata  <= '0;
      s_rdata <= '0;
      s_rresp <= '0;
      s_bresp <= '0;
    end else begin
      state <= state_nxt;
      if (state == BR_IDLE) begin
        paddr  <= wr_req ? s_awaddr : s_araddr;
        pwrite <= wr_req;
        pwdata <= s_wdata;
      end
      if (state == BR_ACCESS && pready) begin
        s_rdata <= prdata;
        s_rresp <= {pslverr, 1'b0};
        s_bresp <= {pslverr, 1'b0};
      end
    end
endmodule
