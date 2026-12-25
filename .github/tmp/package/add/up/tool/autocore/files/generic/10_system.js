'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';

var getLocaltime = rpc.declare({
	object: 'luci',
	method: 'getUnixtime',
	expect: { result: 0 }
});

var callLuciDescription = rpc.declare({
	object: 'luci',
	method: 'getDescription'
});

var callSystemBoard = rpc.declare({
	object: 'system',
	method: 'board'
});

var callSystemInfo = rpc.declare({
	object: 'system',
	method: 'info'
});

var callCPUBench = rpc.declare({
	object: 'luci',
	method: 'getCPUBench'
});

var callCPUInfo = rpc.declare({
	object: 'luci',
	method: 'getCPUInfo'
});

var callPlatInfo = rpc.declare({
	object: 'luci',
	method: 'getPlatInfo'
});

var callCPUUsage = rpc.declare({
	object: 'luci',
	method: 'getCPUUsage'
});

var callTempInfo = rpc.declare({
	object: 'luci',
	method: 'getTempInfo'
});

return baseclass.extend({
	title: _('System'),

	load: function() {
		return Promise.all([
			L.resolveDefault(callSystemBoard(), {}),
			L.resolveDefault(callSystemInfo(), {}),
			L.resolveDefault(callCPUBench(), {}),
			L.resolveDefault(callCPUInfo(), {}),
			L.resolveDefault(callCPUUsage(), {}),
			L.resolveDefault(callPlatInfo(), {}),
			L.resolveDefault(callTempInfo(), {}),
			L.resolveDefault(callLuciDescription(), {}),
			L.resolveDefault(getLocaltime(), 0),
			uci.load('system')
		]);
	},

	render: function(data) {
		var boardinfo   = data[0],
		    systeminfo  = data[1],
		    cpubench    = data[2],
		    cpuinfo     = data[3],
		    cpuusage    = data[4],
		    platinfo = data[5],
		    tempinfo    = data[6],
		    luciversion = data[7];
		    unixtime    = data[8];
		var datestr = null;

		if (unixtime) {
			var date = new Date(unixtime * 1000),
				zn = uci.get('system', '@system[0]', 'zonename')?.replaceAll(' ', '_') || 'UTC',
				ts = uci.get('system', '@system[0]', 'clock_timestyle') || 0,
				hc = uci.get('system', '@system[0]', 'clock_hourcycle') || 0;

			datestr = new Intl.DateTimeFormat(undefined, {
				dateStyle: 'medium',
				timeStyle: (ts == 0) ? 'long' : 'full',
				hourCycle: (hc == 0) ? undefined : hc,
				timeZone: zn
			}).format(date);
		}
		var fields = [
			_('Hostname'),         boardinfo.hostname,
			_('Model'),            boardinfo.model + (cpubench.cpubench || ''),
			_('Architecture'),     cpuinfo.cpuinfo || '',
			_('Target Platform'),  (L.isObject(boardinfo.release) ? boardinfo.release.target : '')  + (' - ' + (platinfo.platinfo || '')),
			_('Firmware Version'), luciversion.description || '',
			_('Kernel Version'),   boardinfo.kernel || '',
			_('Local Time'),       datestr,
			_('Uptime'),           systeminfo.uptime ? '%t'.format(systeminfo.uptime) : null,
			_('Load Average'),     Array.isArray(systeminfo.load) ? '%.2f, %.2f, %.2f'.format(
				systeminfo.load[0] / 65535.0,
				systeminfo.load[1] / 65535.0,
				systeminfo.load[2] / 65535.0
			) : null,
			_('CPU usage'),    cpuusage.cpuusage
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
        table.appendChild(E('tr', { 
            'class': 'tr' 
        }, [
            E('td', { 
                'class': 'td left',
                'width': '33%'
            }, _('Help')),
            E('td', { 
                'class': 'td left'
            }, [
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
            ])]));

		return table;
	}
});
