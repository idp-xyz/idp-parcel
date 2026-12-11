echo "== FBA 直飞线的周期安排（transport-fulfillment：直飞连接四班，另补枢纽→末端穿梭七班） =="
# 206 一节登的 FBA 直飞线要有班期，走它的包裹才准备得出运输机会。取值与推算见 README 组成表 data/transport-fba-line/ 一行。
# 直飞四班走 SYN-CONN-SHA-SIN；穿梭七班走已采用的 SYN-CONN-SIN-LM，补的是 750 一节的穿梭接不住的那两段时刻，
# 让这条连接整天有班可接。放在 data/transport-fba-line/ 而不是 data/transport/：后者每一份的连接都要对得上参考配置。
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/01-schedule-template-sha-sin-direct-0030.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/02-schedule-template-sha-sin-direct-0630.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/03-schedule-template-sha-sin-direct-1230.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/04-schedule-template-sha-sin-direct-1830.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/05-schedule-template-sin-lm-shuttle-0800.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/06-schedule-template-sin-lm-shuttle-0930.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/07-schedule-template-sin-lm-shuttle-1100.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/08-schedule-template-sin-lm-shuttle-1200.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/09-schedule-template-sin-lm-shuttle-1800.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/10-schedule-template-sin-lm-shuttle-1930.json"
"$BIN/parcel-transport-register" schedule-template -input "$SEEDS/transport-fba-line/11-schedule-template-sin-lm-shuttle-2000.json"
