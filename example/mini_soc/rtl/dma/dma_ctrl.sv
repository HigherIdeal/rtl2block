// FIFO가 찰 때까지 읽고, 빌 때까지 쓰기를 되풀이한다.
module dma_ctrl (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        start,
  input  logic [31:0] src,
  input  logic [31:0] dst,
  input  logic [15:0] len,
  output logic        busy,
  output logic        done,
  output logic        fifo_push,
  output logic        fifo_pop,
  input  logic [3:0]  fifo_count,
  output logic [31:0] araddr,
  output logic        arvalid,
  input  logic        arready,
  input  logic        rvalid,
  output logic        rready,
  output logic [31:0] awaddr,
  output logic        awvalid,
  input  logic        awready,
  output logic        wvalid,
  input  logic        wready,
  input  logic        bvalid,
  output logic        bready
);
  typedef enum logic [2:0] {DMA_IDLE, DMA_RD_ADDR, DMA_RD_DATA, DMA_WR_REQ, DMA_WR_RESP, DMA_DONE} state_t;
  state_t state, state_nxt;

  logic [15:0] rd_left, wr_left;
  logic        aw_done, w_done;

  assign busy      = (state != DMA_IDLE);
  assign done      = (state == DMA_DONE);
  assign arvalid   = (state == DMA_RD_ADDR);
  assign rready    = (state == DMA_RD_DATA);
  assign awvalid   = (state == DMA_WR_REQ) && !aw_done;
  assign wvalid    = (state == DMA_WR_REQ) && !w_done;
  assign bready    = (state == DMA_WR_RESP);
  assign fifo_push = rvalid && rready;
  assign fifo_pop  = bvalid && bready;

  always_comb begin
    state_nxt = state;
    case (state)
      DMA_IDLE:    if (start) state_nxt = (len == 16'd0) ? DMA_DONE : DMA_RD_ADDR;
      DMA_RD_ADDR: if (arready) state_nxt = DMA_RD_DATA;
      DMA_RD_DATA: if (rvalid) state_nxt = (rd_left == 16'd1 || fifo_count == 4'd7) ? DMA_WR_REQ : DMA_RD_ADDR;
      DMA_WR_REQ:  if ((aw_done || awready) && (w_done || wready)) state_nxt = DMA_WR_RESP;
      DMA_WR_RESP: if (bvalid) begin
                     if (wr_left == 16'd1)        state_nxt = DMA_DONE;
                     else if (fifo_count == 4'd1) state_nxt = DMA_RD_ADDR;
                     else                         state_nxt = DMA_WR_REQ;
                   end
      DMA_DONE:    state_nxt = DMA_IDLE;
      default:     state_nxt = DMA_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      state   <= DMA_IDLE;
      araddr  <= '0;
      awaddr  <= '0;
      rd_left <= '0;
      wr_left <= '0;
      aw_done <= 1'b0;
      w_done  <= 1'b0;
    end else begin
      state <= state_nxt;
      if (state == DMA_IDLE && start) begin
        araddr  <= src;
        awaddr  <= dst;
        rd_left <= len;
        wr_left <= len;
      end
      if (fifo_push) begin
        araddr  <= araddr + 32'd4;
        rd_left <= rd_left - 16'd1;
      end
      if (fifo_pop) begin
        awaddr  <= awaddr + 32'd4;
        wr_left <= wr_left - 16'd1;
      end
      if (state != DMA_WR_REQ) {aw_done, w_done} <= 2'b00;
      else begin
        if (awready) aw_done <= 1'b1;
        if (wready)  w_done  <= 1'b1;
      end
    end
endmodule
