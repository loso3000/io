'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';

// ==================== RPC 声明 ====================
var callLuciDescription = rpc.declare({ object: 'luci', method: 'getDescription' });
var callSystemBoard     = rpc.declare({ object: 'system', method: 'board' });
var callSystemInfo      = rpc.declare({ object: 'system', method: 'info' });
var callCPUBench        = rpc.declare({ object: 'luci', method: 'getCPUBench' });
var callCPUInfo         = rpc.declare({ object: 'luci', method: 'getCPUInfo' });
var callPlatInfo        = rpc.declare({ object: 'luci', method: 'getPlatInfo' });
var callCPUUsage        = rpc.declare({ object: 'luci', method: 'getCPUUsage' });
var callTempInfo        = rpc.declare({ object: 'luci', method: 'getTempInfo' });


// ==================== CSS 注入（CPU viewMode 切换按钮样式） ====================
document.head.append(E('style', {'type': 'text/css'},
`
.cpu-status-view-mode-entry {
    display: inline-block;
    cursor: pointer;
    margin: 2px !important;
    padding: 2px 4px;
    border: 1px dotted;
    -webkit-border-radius: 4px;
    -moz-border-radius: 4px;
    border-radius: 4px;
    opacity: 0.7;
}
.cpu-status-view-mode-entry-checked {
    border: 1px solid;
    opacity: 1;
}
`));

return baseclass.extend({
    title: _('System'),

    // ==================== CPU 详细状态配置 ====================
    viewName: 'cpu_status',
    availableViewModes: {
        0: [ 'allCPUs', _('Load') ],
        1: [ 'eachCPU', _('Detailed load') ],
    },
    viewMode: 0,
    lastStatArray: null,

    // ==================== 加载 ====================
    load: function() {
        this.restoreSettingsFromLocalStorage();
        return Promise.all([
            L.resolveDefault(callSystemBoard(), {}),
            L.resolveDefault(callSystemInfo(), {}),
            L.resolveDefault(callCPUBench(), {}),
            L.resolveDefault(callCPUInfo(), {}),
            L.resolveDefault(callCPUUsage(), {}),
            L.resolveDefault(callPlatInfo(), {}),
            L.resolveDefault(callTempInfo(), {}),
            L.resolveDefault(callLuciDescription(), {}),
            L.resolveDefault(fs.read('/proc/stat'), null),   // ★ 新增：读 /proc/stat
            uci.load('system')
        ]);
    },

    // ==================== 渲染 ====================
    render: function(data) {
        var boardinfo   = data[0] || {},
            systeminfo  = data[1] || {},
            cpubench    = data[2] || {},
            cpuinfo     = data[3] || {},
            cpuusage    = data[4] || {},
            platinfo    = data[5] || {},
            tempinfo    = data[6] || {},
            luciversion = data[7] || {},
            cpuData     = data[8];                    // ★ /proc/stat 原始文本

        var datestr = null;
        if (systeminfo.localtime) {
            var date = new Date(systeminfo.localtime * 1000);
            datestr = '%04d-%02d-%02d %02d:%02d:%02d'.format(
                date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
                date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()
            );
        }

        var fields = [
            _('Hostname'),         boardinfo.hostname,
            _('Model'),            (boardinfo.model || '') + (cpubench.cpubench || ''),
            _('Architecture'),     cpuinfo.cpuinfo || '',
            _('Target Platform'),  (L.isObject(boardinfo.release) ? boardinfo.release.target : '')
                                    + (' - ' + (platinfo.platinfo || '')),
            _('Firmware Version'), luciversion.description || '',
            _('Kernel Version'),   boardinfo.kernel || '',
            _('Local Time'),       datestr,
            _('Uptime'),           systeminfo.uptime ? '%t'.format(systeminfo.uptime) : null,
            _('Load Average'),     Array.isArray(systeminfo.load) ? '%.2f, %.2f, %.2f'.format(
                systeminfo.load[0] / 65535.0,
                systeminfo.load[1] / 65535.0,
                systeminfo.load[2] / 65535.0
            ) : null
        ];

        if (tempinfo.tempinfo) {
            fields.splice(6, 0, _('Temperature'), tempinfo.tempinfo);
        }

        var table = E('table', { 'class': 'table' });
        for (var i = 0; i < fields.length; i += 2) {
            table.appendChild(E('tr', { 'class': 'tr' }, [
                E('td', { 'class': 'td left', 'width': '33%' }, [ fields[i] ]),
                E('td', { 'class': 'td left' }, [ (fields[i + 1] != null) ? fields[i + 1] : '?' ])
            ]));
        }

        table.appendChild(E('tr', { 'class': 'tr' }, [
            E('td', { 'class': 'td left', 'width': '33%' }, _('Help')),
            E('td', { 'class': 'td left' }, [
                E('a', {
                    'href': 'https://github.com/sirpdboy/openwrt/issues',
                    'class': 'btn cbi-button cbi-button-reset',
                    'target': '_blank'
                }, _('Update suggestions')),
                ' ',
                E('a', {
                    'href': 'https://t.me/joinchat/RV6mxIxZJVDByibQ',
                    'class': 'btn cbi-button cbi-button-save',
                    'target': '_blank'
                }, _('TG Chat group'))
            ])
        ]));

        // ★ 追加 CPU 详细区块
        var blocks = [table];
        if (cpuData) {
            var cpuBlock = this.renderCPUDetail(cpuData);
            if (cpuBlock) blocks.push(cpuBlock);
        }

        return E('div', {}, blocks);
    },

    // ==================== CPU 详细状态渲染 ====================
    renderCPUDetail: function(cpuData) {
        let cpuStatArray = this.parseProcData(cpuData);

        // 单核处理：/proc/stat 只有 cpu + cpu0 两行时，slice 掉总行
        if (cpuStatArray.length === 2) {
            cpuStatArray = cpuStatArray.slice(1, 2);
            if (this.viewMode > 1) this.viewMode = 0;
        }

        let cpuLoadArray = this.calcCPULoad(cpuStatArray);
        let cpuTable = this.makeCPUTable(cpuLoadArray);

        let viewModeSelectFunc = value => {
            this.saveSettingsToLocalStorage(value);
            this.viewMode = value;
            viewModeEntries.forEach(i => {
                i.classList.remove('cpu-status-view-mode-entry-checked');
            });
            viewModeEntries[value].classList.add('cpu-status-view-mode-entry-checked');
            let newTable = this.makeCPUTable(cpuLoadArray);
            cpuTable.replaceWith(newTable);
            cpuTable = newTable;
        };

        let viewModeSelectOnClick = ev => {
            viewModeSelectFunc(ev.target.dataset.value);
            ev.target.blur();
        };

        let viewModeEntries = [];
        for (let [i, v] of Object.entries(this.availableViewModes)) {
            viewModeEntries.push(
                E('span', {
                    'class': 'cpu-status-view-mode-entry',
                    'href': 'javascript:void(0)',
                    'data-value': i,
                    'click': viewModeSelectOnClick,
                }, v[1])
            );
        }

        viewModeSelectFunc(this.viewMode);
        this.lastStatArray = cpuStatArray;

        return E('div', { 'class': 'cbi-section' }, [
            E('div', { 'style': 'margin-top:1em; text-align: center!important;' }, viewModeEntries),
            cpuTable,
        ]);
    },

    // ==================== CPU 状态存取 ====================
    restoreSettingsFromLocalStorage() {
        let viewModeLocal = localStorage.getItem(`luci-app-${this.viewName}-viewMode`);
        if (viewModeLocal) {
            this.viewMode = Number(viewModeLocal);
        }
    },

    saveSettingsToLocalStorage(viewMode) {
        if (this.viewMode != viewMode) {
            localStorage.setItem(`luci-app-${this.viewName}-viewMode`, String(viewMode));
        }
    },

    parseProcData(data) {
        let cpuStatArray = [];
        let statItemsArray = data.trim().split('\n').filter(s => s.startsWith('cpu'));

        for (let str of statItemsArray) {
            let arr = str.split(/\s+/).slice(0, 8);
            arr[0] = (arr[0] === 'cpu') ? Infinity : arr[0].replace('cpu', '');
            cpuStatArray.push(arr.map(e => Number(e)));
        }

        cpuStatArray.sort((a, b) => a[0] - b[0]);
        return cpuStatArray;
    },

    calcCPULoad(cpuStatArray) {
        let retArray = [];
        cpuStatArray.forEach((c, i) => {
            let loadUser = 0, loadNice = 0, loadSys = 0, loadIdle = 0,
                loadIo = 0, loadIrq = 0, loadSirq = 0, loadAvg = 0;
            if (this.lastStatArray !== null && this.lastStatArray.cpuNum === c.cpuNum) {
                let user = c[1] - this.lastStatArray[i][1],
                    nice = c[2] - this.lastStatArray[i][2],
                    sys  = c[3] - this.lastStatArray[i][3],
                    idle = c[4] - this.lastStatArray[i][4],
                    io   = c[5] - this.lastStatArray[i][5],
                    irq  = c[6] - this.lastStatArray[i][6],
                    sirq = c[7] - this.lastStatArray[i][7];
                let sum = user + nice + sys + idle + io + irq + sirq;
                loadUser = Number((100 * user / sum).toFixed(1));
                loadNice = Number((100 * nice / sum).toFixed(1));
                loadSys  = Number((100 * sys / sum).toFixed(1));
                loadIdle = Number((100 * idle / sum).toFixed(1));
                loadIo   = Number((100 * io / sum).toFixed(1));
                loadIrq  = Number((100 * irq / sum).toFixed(1));
                loadSirq = Number((100 * sirq / sum).toFixed(1));
                loadAvg  = Math.round(100 * (user + nice + sys + io + irq + sirq) / sum);
            }
            retArray.push({
                cpuNum: c[0], loadUser, loadNice, loadSys, loadIdle,
                loadIo, loadIrq, loadSirq, loadAvg
            });
        });
        return retArray;
    },

    allCPUs: {
        makeTable() {
            this.table = E('table', { 'class': 'table', 'style': 'width:100%; table-layout:fixed;'  }); 
        },
        append(cpuNum, cpuLoadObj, cpuLoadFlag) {
            if (cpuNum === Infinity) {
                this.table.append(
                    E('tr', { 'class': 'tr' }, [
                        E('td', { 'class': 'td left', 'width': '33%' }, _('Total usage')),
                        E('td', { 'class': 'td' },
                            E('div', {
                                    'class': 'cbi-progressbar',
                                    'title': (cpuLoadFlag) ?
                                        cpuLoadObj.loadAvg + '%' :
                                        _('Calculating') + '...',
                                },
                                E('div', { 'style': 'width:' + cpuLoadObj.loadAvg + '%' })
                            )
                        ),
                    ])
                );
            }
        },
    },

    eachCPU: {
        makeTable() {
            this.table = E('table', { 'class': 'table', 'style': 'width:100%; table-layout:fixed;'  }); 
        },
        append(cpuNum, cpuLoadObj, cpuLoadFlag) {
            this.table.append(
                E('tr', { 'class': 'tr' }, [
                    E('td', { 'class': 'td left', 'width': '33%' },
                        (cpuNum === Infinity) ? _('Total usage') : _('CPU') + ' ' + cpuNum),
                    E('td', { 'class': 'td' },
                        E('div', {
                                'class': 'cbi-progressbar',
                                'title': (cpuLoadFlag) ?
                                    cpuLoadObj.loadAvg + '%' :
                                    _('Calculating') + '...',
                            },
                            E('div', { 'style': 'width:' + cpuLoadObj.loadAvg + '%' })
                        )
                    ),
                ])
            );
        },
    },

    makeCPUTable(cpuLoadArray) {
        let currentView = (this.availableViewModes[this.viewMode] !== undefined) ?
            this[this.availableViewModes[this.viewMode][0]] :
            this[this.availableViewModes[0][0]];
        currentView.makeTable();
        cpuLoadArray.forEach((c, i) => {
            currentView.append(c.cpuNum, c, (this.lastStatArray !== null));
        });
        return currentView.table;
    } 
});