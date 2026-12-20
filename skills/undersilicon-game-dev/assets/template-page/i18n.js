(function (root) {
  'use strict';
  if (!root.GameI18n || typeof root.GameI18n.register !== 'function') return;
  root.GameI18n.register({
    en: {
      '初始化中': 'Initializing',
      '运行中': 'Running',
      '已暂停': 'Paused',
      '已结束': 'Ended',
      '暂停': 'Pause',
      '继续': 'Resume',
      '待机': 'Idle',
      '输出中': 'Active',
      '等待 DeviceAPI 就绪…': 'Waiting for DeviceAPI…',
      '运行中，等待传感器动作…': 'Running — waiting for sensor input…',
      '完成第 {n} 次有效动作': 'Completed rep #{n}',
      '已达成目标次数，游戏完成': 'Target reached — session complete',
      '游戏已暂停，设备已安全停机': 'Paused — outputs stopped safely',
      '游戏已暂停': 'Paused',
      '游戏继续运行': 'Resumed',
      '游戏已继续': 'Resumed',
      '已发送手动开锁指令': 'Manual unlock command sent',
      '手动结束，设备已安全复位': 'Stopped manually — devices reset safely',
      '时间到，游戏结束并安全复位': 'Time up — devices reset safely',
      '游戏已结束，所有设备已安全复位': 'Session ended — devices reset safely',
      '游戏已结束': 'Session ended',
      '未检测到 DeviceAPI，请从控制面板启动': 'DeviceAPI not found — launch from Control Panel',
      '未映射主传感器，当前处于演示模式': 'Primary sensor not mapped — demo mode'
    }
  });
})(typeof window !== 'undefined' ? window : this);
