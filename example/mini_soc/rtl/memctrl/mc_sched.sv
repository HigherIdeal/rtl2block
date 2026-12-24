// 명령 스케줄러: 열린 행이면 바로 접근하고, 아니면 precharge와 activate를 먼저 한다.
module mc_sched (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        cfg_valid,
  input  logic [31:0] cfg_data,
  input  logic        req_valid,
  output logic        req_ready,
  input  logic [64:0] req_data,
  output logic        rsp_valid,
  output logic [32:0] rsp_data,
  output logic [2:0]  phy_cmd,
  output logic [1:0]  phy_ba,
  output logic [12:0] phy_addr,
  output logic        phy_wr,
  output logic        phy_rd,
  output logic [31:0] phy_wdata,
  output logic [3:0]  phy_wstrb,
  input  logic        phy_rvalid,
  input  logic [31:0] phy_rdata
);
  // {RASn, CASn, WEn}
  localparam logic [2:0] C_NOP = 3'b111, C_ACT = 3'b011, C_PRE = 3'b010, C_REF = 3'b001, C_RD = 3'b101, C_WR = 3'b100;

  typedef enum logic [3:0] {
    MC_INIT, MC_IDLE, MC_PRE, MC_TRP, MC_ACT, MC_TRCD, MC_WRITE, MC_READ, MC_CAS, MC_PREA, MC_TRPA, MC_REF, MC_TRFC
  } state_t;
  state_t state, state_nxt;

  logic [3:0]  t_rcd, t_rp;
  logic [7:0]  t_rfc, cnt;
  logic [15:0] t_refi;
  logic        ref_req, ref_ack, cnt_done;
  logic [3:0]  bank_open, bank_hit;
  logic        wr;
  logic [8:0]  col;
  logic [1:0]  bank;
  logic [12:0] row;

  assign wr   = req_data[64];
  assign col  = req_data[44:36];
  assign bank = req_data[46:45];
  assign row  = req_data[59:47];
  assign cnt_done = (cnt == 8'd0);

  mc_refresh u_refresh (.clk(clk), .rst_n(rst_n), .interval(t_refi), .req(ref_req), .ack(ref_ack));

  for (genvar b = 0; b < 4; b++) begin : g_bank
    mc_bank u_bank (
      .clk(clk), .rst_n(rst_n), .row(row),
      .activate(state == MC_ACT && bank == b),
      .precharge(state == MC_PREA || (state == MC_PRE && bank == b)),
      .open(bank_open[b]), .hit(bank_hit[b]));
  end

  always_comb begin
    state_nxt = state;
    case (state)
      MC_INIT:  if (cnt_done) state_nxt = MC_PREA;
      MC_IDLE:  if (ref_req) state_nxt = MC_PREA;
                else if (req_valid) begin
                  if (bank_hit[bank])       state_nxt = wr ? MC_WRITE : MC_READ;
                  else if (bank_open[bank]) state_nxt = MC_PRE;
                  else                      state_nxt = MC_ACT;
                end
      MC_PRE:   state_nxt = MC_TRP;
      MC_TRP:   if (cnt_done) state_nxt = MC_ACT;
      MC_ACT:   state_nxt = MC_TRCD;
      MC_TRCD:  if (cnt_done) state_nxt = wr ? MC_WRITE : MC_READ;
      MC_WRITE: state_nxt = MC_IDLE;
      MC_READ:  state_nxt = MC_CAS;
      MC_CAS:   if (phy_rvalid) state_nxt = MC_IDLE;
      MC_PREA:  state_nxt = MC_TRPA;
      MC_TRPA:  if (cnt_done) state_nxt = MC_REF;
      MC_REF:   state_nxt = MC_TRFC;
      MC_TRFC:  if (cnt_done) state_nxt = MC_IDLE;
      default:  state_nxt = MC_IDLE;
    endcase
  end

  always_comb begin
    phy_cmd  = C_NOP;
    phy_addr = '0;
    case (state)
      MC_PRE:   phy_cmd = C_PRE;
      MC_PREA:  begin phy_cmd = C_PRE; phy_addr = 13'h0400; end
      MC_REF:   phy_cmd = C_REF;
      MC_ACT:   begin phy_cmd = C_ACT; phy_addr = row; end
      MC_READ:  begin phy_cmd = C_RD;  phy_addr = {4'h0, col}; end
      MC_WRITE: begin phy_cmd = C_WR;  phy_addr = {4'h0, col}; end
      default:  ;
    endcase
  end

  assign phy_ba    = bank;
  assign phy_wr    = (state == MC_WRITE);
  assign phy_rd    = (state == MC_READ);
  assign phy_wdata = req_data[31:0];
  assign phy_wstrb = req_data[35:32];
  assign ref_ack   = (state == MC_REF);
  assign rsp_valid = phy_wr || (state == MC_CAS && phy_rvalid);
  assign rsp_data  = {phy_wr, phy_rdata};
  assign req_ready = rsp_valid;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state <= MC_INIT;
      cnt   <= 8'd100;
      {t_refi, t_rfc, t_rp, t_rcd} <= {16'd780, 8'd7, 4'd2, 4'd2};
    end else begin
      state <= state_nxt;
      if (cfg_valid) {t_refi, t_rfc, t_rp, t_rcd} <= cfg_data;
      case (state)
        MC_PRE, MC_PREA: cnt <= {4'h0, t_rp};
        MC_ACT:          cnt <= {4'h0, t_rcd};
        MC_REF:          cnt <= t_rfc;
        default:         if (!cnt_done) cnt <= cnt - 8'd1;
      endcase
    end
endmodule
