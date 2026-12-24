// SRAM 어레이 앞단의 AXI4-Lite 제어기
module axi_sram_ctrl (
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
  output logic        mem_ce,
  output logic        mem_we,
  output logic [3:0]  mem_be,
  output logic [11:0] mem_addr,
  output logic [31:0] mem_wdata,
  input  logic [31:0] mem_rdata
);
  typedef enum logic [1:0] {SR_IDLE, SR_READ, SR_RRESP, SR_BRESP} state_t;
  state_t state, state_nxt;

  logic wr_req, rd_req;
  assign wr_req = s_awvalid && s_wvalid;
  assign rd_req = s_arvalid && !wr_req;

  assign s_awready = (state == SR_IDLE) && wr_req;
  assign s_wready  = (state == SR_IDLE) && wr_req;
  assign s_arready = (state == SR_IDLE) && rd_req;
  assign s_bvalid  = (state == SR_BRESP);
  assign s_rvalid  = (state == SR_RRESP);
  assign s_bresp   = 2'b00;
  assign s_rresp   = 2'b00;

  assign mem_ce    = (state == SR_IDLE) && (wr_req || rd_req);
  assign mem_we    = wr_req;
  assign mem_be    = s_wstrb;
  assign mem_addr  = wr_req ? s_awaddr[13:2] : s_araddr[13:2];
  assign mem_wdata = s_wdata;

  always_comb begin
    state_nxt = state;
    case (state)
      SR_IDLE:  if (wr_req) state_nxt = SR_BRESP;
                else if (rd_req) state_nxt = SR_READ;
      SR_READ:  state_nxt = SR_RRESP;
      SR_RRESP: if (s_rready) state_nxt = SR_IDLE;
      SR_BRESP: if (s_bready) state_nxt = SR_IDLE;
      default:  state_nxt = SR_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state   <= SR_IDLE;
      s_rdata <= '0;
    end else begin
      state <= state_nxt;
      if (state == SR_READ) s_rdata <= mem_rdata;
    end
endmodule
