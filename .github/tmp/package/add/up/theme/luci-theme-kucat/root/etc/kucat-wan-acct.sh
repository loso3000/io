#!/bin/sh
# Copyright (C) 2022-2026 The Sirpdboy <herboy2008@gmail.com>
# /etc/wan-acct.sh - 自动检测防火墙类型并创建流量统计规则
# 适配 fw4 (nftables) / fw3 (iptables) / 单臂旁路由

METHOD=""
LAN_CIDR=""
get_lan_cidr() {
    local cidr=""
    # 优先从路由表获取 br-lan 的网段
    cidr=$(ip -4 route show dev br-lan scope link 2>/dev/null | awk '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+$/ {print $1; exit}')
    if [ -n "$cidr" ]; then
        echo "$cidr"
        return
    fi
    # 回退：用 uci 地址 + 掩码，通过 ipcalc 计算
    if command -v ipcalc.sh >/dev/null 2>&1; then
        local ip mask
        ip=$(uci -q get network.lan.ipaddr)
        mask=$(uci -q get network.lan.netmask)
        if [ -n "$ip" ] && [ -n "$mask" ]; then
            eval "$(ipcalc.sh "$ip" "$mask")"
            echo "$NETWORK/$PREFIX"
            return
        fi
    fi
    # 最终兜底
    echo "192.168.1.0/24"
}

LAN_CIDR=$(get_lan_cidr)
[ -z "$LAN_CIDR" ] && LAN_CIDR="192.168.1.0/24"

# ==================== 2. 检测防火墙类型 ====================
detect_method() {
    # 核心判据：内核中是否存在 fw4 的主表
    if command -v nft >/dev/null 2>&1 && nft list tables 2>/dev/null | grep -q 'table inet fw4'; then
        echo "nft"
        return
    fi

    # 回退：如果 iptables 可用，说明是 fw3 环境
    if command -v iptables >/dev/null 2>&1 && iptables -L FORWARD -n >/dev/null 2>&1; then
        echo "iptables"
        return
    fi

    echo ""
}

METHOD=$(detect_method)

if [ -z "$METHOD" ]; then
    echo "wan-acct: cannot detect firewall type, aborting" >&2
    rm -f /tmp/wan-acct-method
    exit 1
fi

echo "wan-acct: detected=$METHOD, lan_cidr=$LAN_CIDR"

# ==================== 3. 创建规则 ====================
setup_nft() {
    nft delete table inet wan_acct 2>/dev/null

    nft add table inet wan_acct
    nft add counter inet wan_acct wan_down
    nft add counter inet wan_acct wan_up

    # 上传：在 PREROUTING 链计数（源 LAN，目的非 LAN）
    nft add chain inet wan_acct prerouting '{ type filter hook prerouting priority -1; policy accept; }'
    nft add rule inet wan_acct prerouting \
        ip saddr "$LAN_CIDR" ip daddr != "$LAN_CIDR" \
        counter name wan_up

    # 下载：在 POSTROUTING 链计数（目的 LAN，源非 LAN）
    nft add chain inet wan_acct postrouting '{ type filter hook postrouting priority -1; policy accept; }'
    nft add rule inet wan_acct postrouting \
        ip daddr "$LAN_CIDR" ip saddr != "$LAN_CIDR" \
        counter name wan_down
}
setup_iptables() {
    # 清理旧链
    iptables -D PREROUTING -j WAN_ACCT_UP 2>/dev/null
    iptables -D POSTROUTING -j WAN_ACCT_DOWN 2>/dev/null
    iptables -F WAN_ACCT_UP 2>/dev/null
    iptables -F WAN_ACCT_DOWN 2>/dev/null
    iptables -N WAN_ACCT_UP 2>/dev/null
    iptables -N WAN_ACCT_DOWN 2>/dev/null

    # 上传：PREROUTING（源 LAN，目的非 LAN）
    iptables -A WAN_ACCT_UP -s "$LAN_CIDR" ! -d "$LAN_CIDR" \
        -m comment --comment "wan_acct_up" -j RETURN
    iptables -I PREROUTING 1 -j WAN_ACCT_UP

    # 下载：POSTROUTING（目的 LAN，源非 LAN）
    iptables -A WAN_ACCT_DOWN -d "$LAN_CIDR" ! -s "$LAN_CIDR" \
        -m comment --comment "wan_acct_down" -j RETURN
    iptables -I POSTROUTING 1 -j WAN_ACCT_DOWN
}


case "$METHOD" in
    nft)      setup_nft ;;
    iptables) setup_iptables ;;
esac

# ==================== 4. 写检测结果供前端读 ====================
echo "$METHOD" > /tmp/wan-acct-method
echo "$LAN_CIDR" > /tmp/wan-acct-lancidr
