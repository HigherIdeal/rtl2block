// 슬레이브 하나의 읽기 채널(AR, R) 중재
module axi_rd_arb #(parameter int N = 2, parameter int IW = 1) (
  input  logic               clk,
  input  logic               rst_n,
  input  logic [N-1:0]       req,
  output logic [N-1:0]       owner,
  input  logic [N-1:0][31:0] m_araddr,
  output logic [N-1:0]       m_arready,
  output logic [31:0]        m_rdata,
  output logic [1:0]         m_rresp,
  output logic [N-1:0]       m_rvalid,
  input  logic [N-1:0]       m_rready,
  output logic [31:0]        s_araddr,
  output logic               s_arvalid,
  input  logic               s_arready,
  input  logic [31:0]        s_rdata,
  input  logic [1:0]         s_rresp,
  input  logic               s_rvalid,
  output logic               s_rready
);
  typedef enum logic [1:0] {RA_IDLE, RA_ADDR, RA_DATA} state_t;
  state_t state, state_nxt;

  logic [IW-1:0] win, gnt;
  logic          any;

  rr_arbiter #(.N(N), .IW(IW)) u_rr (
    .clk(clk), .rst_n(rst_n), .req(req), .take(state == RA_IDLE), .valid(any), .index(win));

  assign s_araddr  = m_araddr[gnt];
  assign s_arvalid = (state == RA_ADDR);
  assign s_rready  = (state == RA_DATA) && m_rready[gnt];
  assign m_rdata   = s_rdata;
  assign m_rresp   = s_rresp;

  always_comb begin
    owner     = '0;
    m_arready = '0;
    m_rvalid  = '0;
    owner[gnt]     = (state != RA_IDLE);
    m_arready[gnt] = s_arvalid && s_arready;
    m_rvalid[gnt]  = (state == RA_DATA) && s_rvalid;
  end

  always_comb begin
    state_nxt = state;
    case (state)
      RA_IDLE: if (any) state_nxt = RA_ADDR;
      RA_ADDR: if (s_arready) state_nxt = RA_DATA;
      RA_DATA: if (s_rvalid && s_rready) state_nxt = RA_IDLE;
      default: state_nxt = RA_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state <= RA_IDLE;
      gnt   <= '0;
    end else begin
      state <= state_nxt;
      if (state == RA_IDLE) gnt <= win;
    end
endmodule
