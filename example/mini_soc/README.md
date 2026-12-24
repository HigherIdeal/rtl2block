# mini_soc

rtl2block을 시험해 볼 작은 계층형 SoC입니다. rtl2block에서 이 폴더를 열면 `soc_top`이 top으로 잡힙니다.

```
soc_top
├─ u_rst_sys, u_rst_mem   클럭별 리셋 동기화
├─ u_dma                  APB 레지스터, FSM, FIFO를 가진 AXI4-Lite 마스터
├─ u_xbar                 AXI4-Lite 크로스바 (마스터 2, 슬레이브 3)
├─ u_sram_ctrl, u_sram    SRAM 제어기, 매크로 8개로 만든 16KB 어레이
├─ u_axi2apb, u_apb_dec   APB 브리지와 디코더
├─ u_timer, u_gpio        APB 주변장치
├─ u_memctrl              비동기 FIFO 2개, CDC 핸드셰이크, 스케줄러, PHY
└─ u_dram                 DRAM
```

- 클럭은 `clk_sys`와 `clk_mem` 두 개이고, 경계는 `u_memctrl` 안에 있습니다.
- `macro/`의 SRAM과 DRAM은 포트만 있는 블랙박스입니다. 시뮬레이션할 때만 `SIM_MODEL`로 간이 모델을 켭니다.
- 구조를 보여 주려는 예제입니다. AXI는 버스트가 없는 AXI4-Lite이고, 합성과 타이밍은 확인하지 않았습니다.

동작 확인(Verilator 5 이상): `tests/mini_soc.sh`
