#!/bin/bash
# =============================================================================================
#  远程桌面 · 中转服务器一键脚本 1.0.1（在你自己的 Linux 云服务器上运行，需要 root；x86_64 / ARM64 通用）
#
#  用途：手机在外面（4G/5G、别人家的 Wi-Fi）时，通过这台服务器连回家里的电脑。
#  装的是开源的 frp 服务端（frps），只给远程桌面用，单独的目录和服务，不影响服务器上的其他程序。
#
#  用法：
#    bash remotedesk-server.sh install            安装（或更新配置，口令保持不变）
#    bash remotedesk-server.sh install --pcs 3    最多给 3 台电脑用（默认 2 台）
#    bash remotedesk-server.sh code               再次显示“服务器连接码”
#    bash remotedesk-server.sh status             查看运行状态
#    bash remotedesk-server.sh new-token          换一个新口令（所有电脑都要重新粘贴连接码）
#    bash remotedesk-server.sh uninstall          卸载
#  装好以后脚本会复制一份到服务器上，在任何目录都可以直接运行：
#    remotedesk-server code / status / new-token / uninstall
#  可选参数：
#    --host <地址>       手机和电脑连服务器用的公网 IP 或域名（默认自动检测公网 IP）
#    --bind-port <端口>  电脑连服务器的端口（默认 31641，TCP 和 UDP 都要放行）
#    --pcs <数量>        最多几台电脑同时挂在这台服务器上（1~10，默认 2）
#    --pc-name <名字>    给这台电脑登记一个编号（电脑端“一键配置服务器”自动传，同名的电脑总拿到同一个编号；
#                        编号不够时自动加大 --pcs）
#    --machine           最后多输出一行 RDRESULT {...}，给电脑端读取
#
#  最省事的用法：不用登录服务器，在“远程桌面电脑端 → 外网中转 → 一键配置服务器”里填服务器 IP 和 SSH 密码，
#  电脑端会自动上传本脚本并运行。
#
#  端口：第 N 台电脑（N 从 1 开始）的端口组基准 B = 31644 + 100×(N-1)，用到：
#    TCP：B-5、B、B+21        UDP：B+9、B+10、B+11
#  例：第 1 台 TCP 31639,31644,31665  UDP 31653-31655；第 2 台 TCP 31739,31744,31765  UDP 31753-31755
# =============================================================================================
set -e

RD_VERSION="1.0.4"
FRP_VERSION="0.71.1"
NAME="remotedesk-frps"
BIN_DIR="/opt/remotedesk-frp"
CONF_DIR="/etc/remotedesk-frp"
CONF="$CONF_DIR/frps.toml"
META="$CONF_DIR/remotedesk.env"
PCS_LIST="$CONF_DIR/pcs.list"   # 每行“编号<Tab>电脑名”，编号从 0 开始
LOG="/var/log/remotedesk-frps.log"
UNIT="/etc/systemd/system/$NAME.service"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$HERE/$(basename "${BASH_SOURCE[0]}")"
CMD_LINK="/usr/local/bin/remotedesk-server"

c_ok() { printf '\033[32m%s\033[0m\n' "$*"; }
c_warn() { printf '\033[33m%s\033[0m\n' "$*"; }
c_err() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
die() { c_err "错误：$*"; exit 1; }

need_root() { [ "$(id -u)" = 0 ] || die "请用 root 运行（前面加 sudo）"; }

# ---------------------------------------------------------------------------------------------
# 参数

CMD="${1:-help}"
shift || true
OPT_HOST=""
OPT_BIND=""
OPT_PCS=""
OPT_PCNAME=""
OPT_MACHINE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --host) OPT_HOST="$2"; shift 2 ;;
    --bind-port) OPT_BIND="$2"; shift 2 ;;
    --pcs) OPT_PCS="$2"; shift 2 ;;
    --pc-name) OPT_PCNAME="$2"; shift 2 ;;
    --machine) OPT_MACHINE=1; shift ;;
    *) die "不认识的参数：$1" ;;
  esac
done

load_meta() {
  HOST=""; BIND_PORT=""; PCS=""; TOKEN=""
  # shellcheck disable=SC1090
  [ -f "$META" ] && . "$META"
  return 0
}

save_meta() {
  umask 077
  cat > "$META" <<EOF
HOST='$HOST'
BIND_PORT='$BIND_PORT'
PCS='$PCS'
TOKEN='$TOKEN'
EOF
  chmod 600 "$META"
  umask 022
}

new_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

detect_host() {
  local ip=""
  for url in https://api.ipify.org https://ifconfig.me/ip https://ipinfo.io/ip; do
    ip=$(curl -fsS4 --max-time 6 "$url" 2>/dev/null | tr -d '[:space:]') || true
    if printf '%s' "$ip" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
      echo "$ip"
      return 0
    fi
  done
  return 1
}

# 端口组
group_base() { echo $((31644 + 100 * $1)); }
tcp_ports() {
  local out="" i b
  for ((i = 0; i < PCS; i++)); do
    b=$(group_base $i)
    out="$out $((b - 5)) $b $((b + 21))"
  done
  echo $out
}
udp_ports() {
  local out="" i b
  for ((i = 0; i < PCS; i++)); do
    b=$(group_base $i)
    out="$out $((b + 9))-$((b + 11))"
  done
  echo $out
}

# 服务器连接码：RD1: + base64url(JSON)。电脑端“外网中转”页粘贴它即可，里面有口令，不要发到公开的地方
connection_code() {
  local json
  json=$(printf '{"v":1,"s":"%s","p":%s,"t":"%s","n":%s}' "$HOST" "$BIND_PORT" "$TOKEN" "$PCS")
  printf 'RD1:%s' "$(printf '%s' "$json" | base64 | tr -d '\n=' | tr '+/' '-_')"
}

# ---------------------------------------------------------------------------------------------
# frps 程序：优先用和脚本放在一起的压缩包，没有就从 GitHub 下载

arch_name() {
  case "$(uname -m)" in
    x86_64 | amd64) echo amd64 ;;
    aarch64 | arm64) echo arm64 ;;
    armv7l | armv7) echo arm ;;
    *) die "不支持的 CPU 架构：$(uname -m)" ;;
  esac
}

install_frps_binary() {
  local arch tarball url tmp
  if [ -x "$BIN_DIR/frps" ] && [ "$("$BIN_DIR/frps" --version 2>/dev/null)" = "$FRP_VERSION" ]; then
    echo "frps $FRP_VERSION 已经装好"
    return 0
  fi
  CHANGED=1
  arch=$(arch_name)
  tarball="frp_${FRP_VERSION}_linux_${arch}.tar.gz"
  tmp=$(mktemp -d)
  if [ -f "$HERE/$tarball" ]; then
    echo "使用随脚本附带的 $tarball"
    cp "$HERE/$tarball" "$tmp/"
  else
    url="https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/${tarball}"
    echo "下载 $url"
    curl -fL --retry 3 --max-time 300 -o "$tmp/$tarball" "$url" \
      || die "下载 frp 失败。服务器访问不了 GitHub 的话，把 $tarball 和本脚本放在同一个目录再运行"
  fi
  tar -xzf "$tmp/$tarball" -C "$tmp"
  mkdir -p "$BIN_DIR"
  install -m 755 "$tmp/frp_${FRP_VERSION}_linux_${arch}/frps" "$BIN_DIR/frps"
  rm -rf "$tmp"
}

# ---------------------------------------------------------------------------------------------
# 防火墙：只开远程桌面用到的端口（云服务器的“安全组”脚本改不了，需要你在云控制台手动放行）

open_firewall() {
  local p tcp udp
  tcp="$BIND_PORT $(tcp_ports)"
  udp="$BIND_PORT $(udp_ports)"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    for p in $tcp; do ufw allow "$p/tcp" comment "remotedesk" >/dev/null; done
    for p in $udp; do ufw allow "${p/-/:}/udp" comment "remotedesk" >/dev/null; done
    c_ok "已在 ufw 防火墙放行远程桌面端口"
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    for p in $tcp; do firewall-cmd --permanent --add-port="$p/tcp" >/dev/null; done
    for p in $udp; do firewall-cmd --permanent --add-port="$p/udp" >/dev/null; done
    firewall-cmd --reload >/dev/null
    c_ok "已在 firewalld 防火墙放行远程桌面端口"
  else
    echo "系统防火墙没有开启（ufw / firewalld），跳过"
  fi
}

# 按电脑名登记编号：同一台电脑重复运行拿到同一个编号，新电脑拿第一个空着的编号
assign_group() {
  local name="$1" i
  mkdir -p "$CONF_DIR"
  touch "$PCS_LIST"
  chmod 600 "$PCS_LIST"
  GROUP=$(awk -F'\t' -v n="$name" '$2 == n { print $1; exit }' "$PCS_LIST")
  if [ -z "$GROUP" ]; then
    for ((i = 0; i < 10; i++)); do
      if ! awk -F'\t' -v g="$i" '$1 == g { f = 1 } END { exit !f }' "$PCS_LIST"; then GROUP=$i; break; fi
    done
    [ -n "$GROUP" ] || die "这台服务器已经登记满 10 台电脑了：编辑 $PCS_LIST 删掉不用的电脑再试"
    printf '%s\t%s\n' "$GROUP" "$name" >> "$PCS_LIST"
  fi
  if [ "$PCS" -lt $((GROUP + 1)) ]; then PCS=$((GROUP + 1)); fi
}

# 写到临时文件，和现有的一样就不动（不用重启服务，同一台服务器上的其他电脑不会掉线）
replace_if_changed() {
  if [ -f "$2" ] && cmp -s "$1" "$2"; then
    rm -f "$1"
  else
    mv -f "$1" "$2"
    CHANGED=1
  fi
}

write_config() {
  local i b
  mkdir -p "$CONF_DIR"
  umask 077
  {
    echo "# 远程桌面中转（由 remotedesk-server.sh 生成，重新运行 install 会覆盖）"
    echo "bindPort = $BIND_PORT"
    echo "quicBindPort = $BIND_PORT"
    echo "auth.method = \"token\""
    echo "auth.token = \"$TOKEN\""
    echo "transport.tls.force = true"
    echo "transport.quic.keepalivePeriod = 10"
    echo "transport.quic.maxIdleTimeout = 30"
    echo "log.to = \"$LOG\""
    echo "log.level = \"info\""
    echo "log.maxDays = 7"
    echo "allowPorts = ["
    for ((i = 0; i < PCS; i++)); do
      b=$(group_base $i)
      echo "  { single = $((b - 5)) }, { single = $b }, { start = $((b + 9)), end = $((b + 11)) }, { single = $((b + 21)) },"
    done
    echo "]"
  } > "$CONF.new"
  chmod 600 "$CONF.new"
  umask 022
  replace_if_changed "$CONF.new" "$CONF"
}

write_unit() {
  cat > "$UNIT.new" <<EOF
[Unit]
Description=RemoteDesk relay (frps) for the remote desktop app
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$BIN_DIR/frps -c $CONF
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
  replace_if_changed "$UNIT.new" "$UNIT"
}

# 给电脑端读的一行结果
machine_result() {
  [ "$OPT_MACHINE" = 1 ] || return 0
  printf 'RDRESULT {"code":"%s","host":"%s","port":%s,"pcs":%s,"group":%s,"tcp":"%s","udp":"%s","restarted":%s}\n' \
    "$(connection_code)" "$HOST" "$BIND_PORT" "$PCS" "${GROUP:--1}" "$BIND_PORT $(tcp_ports)" "$BIND_PORT $(udp_ports)" \
    "$([ "$CHANGED" = 1 ] && echo true || echo false)"
}

print_summary() {
  local i b
  echo
  c_ok "================ 远程桌面中转服务器 $RD_VERSION ================"
  echo "服务器地址：$HOST"
  echo "电脑连接端口：$BIND_PORT（TCP + UDP）"
  echo "可挂电脑数：$PCS 台"
  echo
  c_warn "【必须做】到云服务器控制台的“安全组 / 防火墙”放行下面的端口（入方向，来源 0.0.0.0/0）："
  echo "  TCP：$BIND_PORT $(tcp_ports)"
  echo "  UDP：$BIND_PORT $(udp_ports)"
  echo
  echo "端口组（电脑端“外网中转”里选的第几台电脑）："
  for ((i = 0; i < PCS; i++)); do
    b=$(group_base $i)
    echo "  第 $((i + 1)) 台电脑：手机外网地址 $HOST:$b"
  done
  echo
  c_warn "【服务器连接码】复制下面整行，粘贴到电脑端“远程桌面电脑端 → 外网中转”："
  echo
  connection_code
  echo
  echo
  c_warn "连接码里有口令，只发给自己的电脑，不要贴到公开的地方。忘了可以在服务器上运行：remotedesk-server code"
  c_ok "===================================================="
}

# ---------------------------------------------------------------------------------------------

cmd_install() {
  need_root
  command -v systemctl >/dev/null 2>&1 || die "需要 systemd（常见的 Ubuntu / Debian / CentOS / Rocky / Alibaba Cloud Linux 都有）"
  command -v curl >/dev/null 2>&1 || die "需要 curl：Ubuntu/Debian 运行 apt install -y curl，CentOS 运行 yum install -y curl"
  load_meta
  [ -n "$OPT_HOST" ] && HOST="$OPT_HOST"
  [ -n "$OPT_BIND" ] && BIND_PORT="$OPT_BIND"
  [ -n "$OPT_PCS" ] && PCS="$OPT_PCS"
  BIND_PORT="${BIND_PORT:-31641}"
  PCS="${PCS:-2}"
  [[ "$PCS" =~ ^[0-9]+$ ]] && [ "$PCS" -ge 1 ] && [ "$PCS" -le 10 ] || die "--pcs 要在 1~10 之间"
  [[ "$BIND_PORT" =~ ^[0-9]+$ ]] && [ "$BIND_PORT" -ge 1024 ] && [ "$BIND_PORT" -le 65535 ] || die "--bind-port 不对"
  if [ -z "$HOST" ]; then
    echo "检测服务器公网 IP…"
    HOST=$(detect_host) || die "检测不到公网 IP，请加参数 --host <你的服务器公网 IP 或域名>"
  fi
  [ -n "$TOKEN" ] || TOKEN=$(new_token)
  CHANGED=0
  GROUP=""
  if [ -n "$OPT_PCNAME" ]; then
    assign_group "$(printf '%s' "$OPT_PCNAME" | tr -cd 'A-Za-z0-9._-' | cut -c1-64)"
  fi

  install_frps_binary
  # 脚本自己也留一份，以后直接运行 remotedesk-server code / status
  if [ "$SELF" != "$BIN_DIR/remotedesk-server.sh" ]; then
    install -m 755 "$SELF" "$BIN_DIR/remotedesk-server.sh"
  fi
  ln -sf "$BIN_DIR/remotedesk-server.sh" "$CMD_LINK" 2>/dev/null || true
  write_config
  save_meta
  write_unit
  touch "$LOG"
  systemctl daemon-reload
  systemctl enable "$NAME" >/dev/null 2>&1
  if [ "$CHANGED" = 1 ] || ! systemctl is-active --quiet "$NAME"; then
    systemctl restart "$NAME"
    CHANGED=1
    sleep 2
  else
    echo "配置没有变化，中转服务照常运行（没有重启）"
  fi
  systemctl is-active --quiet "$NAME" || { tail -n 20 "$LOG" 2>/dev/null; die "服务没有启动起来，看上面的日志"; }
  open_firewall
  c_ok "中转服务已启动，并设置为开机自动运行"
  [ -n "$GROUP" ] && c_ok "这台电脑（$OPT_PCNAME）登记为第 $((GROUP + 1)) 台电脑"
  print_summary
  machine_result
}

cmd_code() {
  need_root
  load_meta
  [ -n "$TOKEN" ] || die "还没有安装，先运行：bash $0 install"
  print_summary
}

cmd_status() {
  load_meta
  systemctl --no-pager status "$NAME" | head -n 5 || true
  echo
  echo "已连上的电脑（最近日志）："
  grep -E "client login info|new proxy|login to server" "$LOG" 2>/dev/null | tail -n 10 || echo "（没有记录）"
}

cmd_new_token() {
  need_root
  load_meta
  [ -n "$HOST" ] || die "还没有安装，先运行：bash $0 install"
  TOKEN=$(new_token)
  write_config
  save_meta
  systemctl restart "$NAME"
  c_warn "口令已更换：每台电脑都要在“外网中转”里重新粘贴下面的新连接码"
  print_summary
}

cmd_uninstall() {
  need_root
  systemctl disable --now "$NAME" >/dev/null 2>&1 || true
  rm -f "$UNIT" "$CMD_LINK"
  systemctl daemon-reload
  rm -rf "$BIN_DIR" "$CONF_DIR"
  c_ok "已卸载远程桌面中转（日志 $LOG 保留，可手动删除；防火墙规则请按需删除）"
}

case "$CMD" in
  install) cmd_install ;;
  code) cmd_code ;;
  status) cmd_status ;;
  new-token) cmd_new_token ;;
  uninstall) cmd_uninstall ;;
  *) sed -n '3,/^# =====/p' "$SELF" | sed '$d' | sed 's/^# \{0,1\}//' ;;
esac
