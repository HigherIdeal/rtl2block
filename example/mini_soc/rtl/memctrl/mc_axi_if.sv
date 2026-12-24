// AXI4-Lite 요청을 명령 하나로 묶고, 돌아온 응답을 B/R 채널로 내보낸다.
module mc_axi_if (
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
  output logic        cmd_valid,
  input  logic        cmd_ready,
  output logic [64:0] cmd_data,
  input  logic        rsp_valid,
  output logic        rsp_ready,
  input  logic [32:0] rsp_data
);
  typedef enum logic [1:0] {AI_IDLE, AI_WAIT, AI_BRESP, AI_RRESP} state_t;
  state_t state, state_nxt;

  logic wr_req, rd_req;
  assign wr_req = s_awvalid && s_wvalid;
  assign rd_req = s_arvalid && !wr_req;

  assign cmd_valid = (state == AI_IDLE) && (wr_req || rd_req);
  assign cmd_data  = {wr_req, 2'b00, wr_req ? s_awaddr[27:2] : s_araddr[27:2], s_wstrb, s_wdata};
  assign s_awready = cmd_valid && cmd_ready && wr_req;
  assign s_wready  = cmd_valid && cmd_ready && wr_req;
  assign s_arready = cmd_valid && cmd_ready && rd_req;
  assign rsp_ready = (state == AI_WAIT);
  assign s_bvalid  = (state == AI_BRESP);
  assign s_rvalid  = (state == AI_RRESP);
  assign s_bresp   = 2'b00;
  assign s_rresp   = 2'b00;

  always_comb begin
    state_nxt = state;
    case (state)
      AI_IDLE:  if (cmd_valid && cmd_ready) state_nxt = AI_WAIT;
      AI_WAIT:  if (rsp_valid) state_nxt = rsp_data[32] ? AI_BRESP : AI_RRESP;
      AI_BRESP: if (s_bready) state_nxt = AI_IDLE;
      AI_RRESP: if (s_rready) state_nxt = AI_IDLE;
      default:  state_nxt = AI_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state   <= AI_IDLE;
      s_rdata <= '0;
    end else begin
      state <= state_nxt;
      if (rsp_valid && rsp_ready) s_rdata <= rsp_data[31:0];
    end
endmodule
