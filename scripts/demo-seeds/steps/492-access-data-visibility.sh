echo "== 数据可见范围授予（access-identity：演示两位操作者看得见全部客户账户与全部仓） =="
# 没授不是全部（dox/contexts/access-identity.md「数据可见范围」）：不登这几笔，配置员与查阅员的委托查阅答不可见、仓册列表为空，
# 演示动线在「等 dispatch 接受」那一步就停。这一格不是端点门，只把范围放进信封；两位各授客户账户与仓两类的「全部」（引用 *）。
# 看得见哪些客户、哪些仓是租户取值，这里登的是演示租户的取值；排在 450 之后，因为授予要指名那里登的操作者。证据只记 S。
"$BIN/parcel-access-register" operator-grant -input "$SEEDS/access/53-grants-data-visibility.json"
