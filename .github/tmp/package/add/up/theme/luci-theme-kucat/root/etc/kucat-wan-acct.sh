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
    # 清理旧表（幂等）
    nft delete table inet wan_acct 2>/dev/null

    # 声明计数器 + 转发链（priority -1 保证在 fw4 主链之前）
    nft add table inet wan_acct
    nft add counter inet wan_acct wan_down
    nft add counter inet wan_acct wan_up
    nft add chain inet wan_acct forward '{ type filter hook forward priority -1; policy accept; }'

    # 下载：目标是 LAN，源不是 LAN（排除局域网互访）
    nft add rule inet wan_acct forward \
        ip daddr "$LAN_CIDR" ip saddr != "$LAN_CIDR" \
        counter name wan_down

    # 上传：源是 LAN，目标不是 LAN
    nft add rule inet wan_acct forward \
        ip saddr "$LAN_CIDR" ip daddr != "$LAN_CIDR" \
        counter name wan_up
}

setup_iptables() {
    # 自定义链 + RETURN 不改变原有策略
    iptables -N WAN_ACCT 2>/dev/null
    iptables -F WAN_ACCT

    # 上传：源 LAN、目的非 LAN → 计数器累计后 RETURN 回 FORWARD
    iptables -A WAN_ACCT -s "$LAN_CIDR" '!' -d "$LAN_CIDR" \
        -m comment --comment "wan_acct_up" -j RETURN

    # 下载：目的 LAN、源非 LAN
    iptables -A WAN_ACCT -d "$LAN_CIDR" '!' -s "$LAN_CIDR" \
        -m comment --comment "wan_acct_down" -j RETURN

    # 挂到 FORWARD 链最前面
    iptables -D FORWARD -j WAN_ACCT 2>/dev/null
    iptables -I FORWARD 1 -j WAN_ACCT
}

case "$METHOD" in
    nft)      setup_nft ;;
    iptables) setup_iptables ;;
esac

# ==================== 4. 写检测结果供前端读 ====================
echo "$METHOD" > /tmp/wan-acct-method
echo "$LAN_CIDR" > /tmp/wan-acct-lancidr
