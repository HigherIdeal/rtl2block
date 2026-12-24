// 슬레이브 하나의 쓰기 채널(AW, W, B) 중재. 한 번에 한 건만 처리한다.
module axi_wr_arb #(parameter int N = 2, parameter int IW = 1) (
  input  logic               clk,
  input  logic               rst_n,
  input  logic [N-1:0]       req,
  output logic [N-1:0]       owner,
  input  logic [N-1:0][31:0] m_awaddr,
  output logic [N-1:0]       m_awready,
  input  logic [N-1:0][31:0] m_wdata,
  input  logic [N-1:0][3:0]  m_wstrb,
  input  logic [N-1:0]       m_wvalid,
  output logic [N-1:0]       m_wready,
  output logic [N-1:0]       m_bvalid,
  output logic [1:0]         m_bresp,
  input  logic [N-1:0]       m_bready,
  output logic [31:0]        s_awaddr,
  output logic               s_awvalid,
  input  logic               s_awready,
  output logic [31:0]        s_wdata,
  output logic [3:0]         s_wstrb,
  output logic               s_wvalid,
  input  logic               s_wready,
  input  logic [1:0]         s_bresp,
  input  logic               s_bvalid,
  output logic               s_bready
);
  typedef enum logic [1:0] {WA_IDLE, WA_XFER, WA_RESP} state_t;
  state_t state, state_nxt;

  logic [IW-1:0] win, gnt;
  logic          any, aw_done, w_done, aw_hs, w_hs;

  rr_arbiter #(.N(N), .IW(IW)) u_rr (
    .clk(clk), .rst_n(rst_n), .req(req), .take(state == WA_IDLE), .valid(any), .index(win));

  assign s_awaddr  = m_awaddr[gnt];
  assign s_wdata   = m_wdata[gnt];
  assign s_wstrb   = m_wstrb[gnt];
  assign s_awvalid = (state == WA_XFER) && !aw_done;
  assign s_wvalid  = (state == WA_XFER) && !w_done && m_wvalid[gnt];
  assign s_bready  = (state == WA_RESP) && m_bready[gnt];
  assign m_bresp   = s_bresp;
  assign aw_hs     = s_awvalid && s_awready;
  assign w_hs      = s_wvalid && s_wready;

  always_comb begin
    owner     = '0;
    m_awready = '0;
    m_wready  = '0;
    m_bvalid  = '0;
    owner[gnt]     = (state != WA_IDLE);
    m_awready[gnt] = aw_hs;
    m_wready[gnt]  = w_hs;
    m_bvalid[gnt]  = (state == WA_RESP) && s_bvalid;
  end

  always_comb begin
    state_nxt = state;
    case (state)
      WA_IDLE: if (any) state_nxt = WA_XFER;
      WA_XFER: if ((aw_done || aw_hs) && (w_done || w_hs)) state_nxt = WA_RESP;
      WA_RESP: if (s_bvalid && s_bready) state_nxt = WA_IDLE;
      default: state_nxt = WA_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state   <= WA_IDLE;
      gnt     <= '0;
      aw_done <= 1'b0;
      w_done  <= 1'b0;
    end else begin
      state <= state_nxt;
      if (state == WA_IDLE) begin
        gnt     <= win;
        aw_done <= 1'b0;
        w_done  <= 1'b0;
      end else begin
        if (aw_hs) aw_done <= 1'b1;
        if (w_hs)  w_done  <= 1'b1;
      end
    end
endmodule
