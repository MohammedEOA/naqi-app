const ping = () => fetch('/ping').catch(() => {}); ping(); setInterval(ping, 5000);
