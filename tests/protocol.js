// 포트 이름으로 버스 프로토콜을 알아보는 규칙(ui/app.js의 protocol) 시험. 사용법: node tests/protocol.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
const a = src.indexOf('const HAND ='), b = src.indexOf('const protoName');
const protocol = new Function(src.slice(a, b) + '; return protocol;')();
// 이름 앞의 >는 이 끝이 구동하는 포트, 뒤의 :는 구조체 이름
const see = s => { const p = protocol(s.split(' ').map(x => { const [n, t] = x.replace('>', '').split(':'); return [n, x[0] === '>', t]; })); return p && `${p.count} ${p.name} ${p.out}`; };
const cases = {
  '>m_awvalid m_awready >m_awaddr >m_wvalid m_bvalid >m_arvalid m_rdata': '1 AXI-Lite true',
  's_axi_awvalid >s_axi_awready s_axi_awlen s_axi_wlast >s_axi_bvalid': '1 AXI false',
  '>a_arvalid a_arready a_rvalid >b_arvalid b_arready b_rvalid': '2 AXI-Lite true',
  's_aw_valid_i >s_aw_ready_o s_w_valid_i s_ar_valid_i': '1 AXI-Lite false',
  '>psel >penable >paddr prdata pready': '1 APB true',
  'psel >prdata >pready >pslverr': '1 APB false',
  'paddr pready': 'null',
  '>haddr >htrans hrdata hready': '1 AHB true',
  '>m_axis_tvalid m_axis_tready >m_axis_tdata': '1 AXI-Stream true',
  '>tl_o:tl_h2d_t tl_i:tl_d2h_t': '1 TL-UL true',
  'tl_i:tl_h2d_t >tl_o:tl_d2h_t': '1 TL-UL false',
  '>wb_cyc_o >wb_stb_o wb_ack_i': '1 Wishbone true',
  '>req_pvld req_prdy >req_pd dat_valid >dat_ready >x_valid x_ready': '3 valid/ready true',
  'wr_valid >data': 'null',
  'phy_data hold busy': 'null',
};
for (const [s, want] of Object.entries(cases)) assert.strictEqual(String(see(s)), want, s);
console.log('프로토콜 인식 통과');
