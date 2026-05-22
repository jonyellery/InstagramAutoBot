import React, { useState, useEffect, useRef } from 'react';
import { FaPlay, FaStop, FaCog, FaUserPlus, FaTrash, FaSignInAlt, FaRobot, FaPowerOff, FaUserShield, FaUserMinus } from 'react-icons/fa';

function App() {
  // Estados
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isBotRunning, setIsBotRunning] = useState(false);
  const [isUnfollowNonFollowersRunning, setIsUnfollowNonFollowersRunning] = useState(false);
  const [isBrowserReady, setIsBrowserReady] = useState(false);
  const [logs, setLogs] = useState([]);
  const [targetAccounts, setTargetAccounts] = useState([]);
  const [whitelistAccounts, setWhitelistAccounts] = useState([]);
  const [newAccount, setNewAccount] = useState('');
  const [newWhitelistAccount, setNewWhitelistAccount] = useState('');
  const [config, setConfig] = useState({
    maxFollowsPerDay: 150,
    maxUnfollowsPerDay: 150,
    followDelayMin: 5000,
    followDelayMax: 60000,
    unfollowDelayMin: 3000,
    unfollowDelayMax: 60000,
    unfollowAfterDays: 3
  });

  const logsEndRef = useRef(null);

  // Carrega configurações ao iniciar
  useEffect(() => {
    loadConfig();
    loadLogs();
    
    // Configura listener de logs em tempo real (apenas uma vez)
    if (window.electronAPI && !window.logListenerSetup) {
      window.logListenerSetup = true;
      window.electronAPI.onLog((log) => {
        setLogs(prev => {
          // Evita duplicatas no frontend
          if (prev.length > 0 && prev[prev.length - 1].message === log.message) {
            return prev;
          }
          return [...prev.slice(-499), log];
        });
      });
    }
  }, []);

  // Auto-scroll dos logs
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const loadConfig = async () => {
    if (window.electronAPI) {
      const data = await window.electronAPI.getConfig();
      if (data.username) setUsername(data.username);
      if (data.password) setPassword(data.password);
      if (data.targetAccounts) setTargetAccounts(data.targetAccounts);
      if (data.whitelistAccounts) setWhitelistAccounts(data.whitelistAccounts);
      if (data.config) setConfig(data.config);
      if (data.isRunning) setIsBotRunning(data.isRunning);
    }
  };

  const loadLogs = async () => {
    if (window.electronAPI) {
      const savedLogs = await window.electronAPI.getLogs();
      // Evita logs duplicados
      setLogs(prev => {
        if (prev.length > 0 && savedLogs.length > 0 && prev[prev.length-1].message === savedLogs[savedLogs.length-1].message) {
          return prev;
        }
        return savedLogs;
      });
    }
  };

  const addLog = (message, type = 'info') => {
    const timestamp = new Date().toLocaleTimeString('pt-BR');
    setLogs(prev => [...prev, { timestamp, message, type }]);
  };

  // Inicializa o navegador
  const initBrowser = async () => {
    try {
      addLog('Inicializando navegador...', 'info');
      const result = await window.electronAPI.initBot();
      if (result) {
        setIsBrowserReady(true);
        addLog('Navegador pronto!', 'success');
      }
    } catch (error) {
      addLog(`Erro ao inicializar: ${error.message}`, 'error');
    }
  };

  // Login no Instagram (abre navegador automaticamente se necessário)
  const handleLogin = async () => {
    if (!username || !password) {
      addLog('Por favor, preencha usuário e senha', 'warning');
      return;
    }

    try {
      // Abre o navegador automaticamente se não estiver aberto
      if (!isBrowserReady) {
        addLog('Abrindo navegador...', 'info');
        await window.electronAPI.initBot();
        setIsBrowserReady(true);
        addLog('Navegador aberto!', 'success');
      }

      // Faz o login
      addLog(`Efetuando login com ${username}...`, 'info');
      const result = await window.electronAPI.login({ username, password });
      
      if (result.success) {
        setIsLoggedIn(true);
        addLog('Login realizado com sucesso!', 'success');
      } else {
        addLog(`Falha no login: ${result.message}`, 'error');
      }
    } catch (error) {
      addLog(`Erro: ${error.message}`, 'error');
    }
  };

  // Adicionar conta alvo
  const addTargetAccount = async () => {
    if (!newAccount.trim()) return;
    
    const cleanedAccount = newAccount.trim().replace('@', '').toLowerCase();
    if (!targetAccounts.includes(cleanedAccount)) {
      const updated = [...targetAccounts, cleanedAccount];
      setTargetAccounts(updated);
      await window.electronAPI.saveTargetAccounts(updated);
      addLog(`Conta ${cleanedAccount} adicionada`, 'success');
    }
    setNewAccount('');
  };

  // Remover conta alvo
  const removeTargetAccount = async (account) => {
    const updated = targetAccounts.filter(a => a !== account);
    setTargetAccounts(updated);
    await window.electronAPI.saveTargetAccounts(updated);
    addLog(`Conta ${account} removida`, 'info');
  };

  // Adicionar conta à whitelist
  const addWhitelistAccount = async () => {
    if (!newWhitelistAccount.trim()) return;
    
    const cleanedAccount = newWhitelistAccount.trim().replace('@', '').toLowerCase();
    if (!whitelistAccounts.includes(cleanedAccount)) {
      const updated = [...whitelistAccounts, cleanedAccount];
      setWhitelistAccounts(updated);
      await window.electronAPI.saveWhitelistAccounts(updated);
      addLog(`Conta ${cleanedAccount} adicionada à whitelist`, 'success');
    }
    setNewWhitelistAccount('');
  };

  // Remover conta da whitelist
  const removeWhitelistAccount = async (account) => {
    const updated = whitelistAccounts.filter(a => a !== account);
    setWhitelistAccounts(updated);
    await window.electronAPI.saveWhitelistAccounts(updated);
    addLog(`Conta ${account} removida da whitelist`, 'info');
  };

  // Salvar configurações
  const saveConfig = async () => {
    await window.electronAPI.saveConfig(config);
    addLog('Configurações salvas!', 'success');
  };

  // Iniciar bot
  const startBot = async () => {
    if (targetAccounts.length === 0) {
      addLog('Adicione pelo menos uma conta alvo!', 'warning');
      return;
    }

    try {
      setIsBotRunning(true);
      addLog('Iniciando bot...', 'info');
      await window.electronAPI.startBot();
      // O bot concluiu um ciclo - reseta o estado
      setIsBotRunning(false);
      addLog('Ciclo do bot concluído', 'success');
    } catch (error) {
      addLog(`Erro ao iniciar: ${error.message}`, 'error');
      setIsBotRunning(false);
    }
  };

  // Parar bot
  const stopBot = async () => {
    try {
      await window.electronAPI.stopBot();
      setIsBotRunning(false);
      setIsUnfollowNonFollowersRunning(false);
      addLog('Bot parado pelo usuário', 'info');
    } catch (error) {
      addLog(`Erro ao parar: ${error.message}`, 'error');
    }
  };

  // Limpar logs
  const clearLogs = async () => {
    setLogs([]);
    if (window.electronAPI) {
      await window.electronAPI.clearLogs();
    }
  };

  // Iniciar função de deixar de seguir quem não segue de volta
  const startUnfollowNonFollowers = async () => {
    try {
      setIsUnfollowNonFollowersRunning(true);
      addLog('Iniciando verificação de seguidores...', 'info');
      await window.electronAPI.unfollowNonFollowersBack();
      addLog('Verificação de seguidores concluída!', 'success');
    } catch (error) {
      addLog(`Erro: ${error.message}`, 'error');
    } finally {
      setIsUnfollowNonFollowersRunning(false);
    }
  };

  // Fechar navegador
  const closeBrowser = async () => {
    try {
      await window.electronAPI.closeBrowser();
      setIsBrowserReady(false);
      setIsLoggedIn(false);
      setIsBotRunning(false);
      addLog('Navegador fechado', 'info');
    } catch (error) {
      addLog(`Erro: ${error.message}`, 'error');
    }
  };

  // Renderização
  return (
    <div className="container">
      <div className="header">
        <h1>🤖 Instagram Auto Bot</h1>
        <p>Automatize suas ações no Instagram de forma segura</p>
      </div>

      {/* Status */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div className={`status-indicator ${isBrowserReady ? 'status-online' : 'status-offline'}`}>
              <span className="status-dot"></span>
              Navegador: {isBrowserReady ? 'Pronto' : 'Inativo'}
            </div>
            
            <div className={`status-indicator ${isLoggedIn ? 'status-online' : 'status-offline'}`}>
              <span className="status-dot"></span>
              Instagram: {isLoggedIn ? `Conectado (${username})` : 'Desconectado'}
            </div>
            
            <div className={`status-indicator ${isBotRunning ? 'status-running' : 'status-offline'}`}>
              <span className="status-dot"></span>
              Bot: {isBotRunning ? 'Executando' : 'Parado'}
            </div>
          </div>
        </div>
      </div>

      {/* Login */}
      {!isLoggedIn && (
        <div className="card">
          <h2><FaSignInAlt /> Login no Instagram</h2>
          <div className="form-row">
            <div className="form-group">
              <label>Usuário do Instagram</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Seu usuário"
              />
            </div>
            <div className="form-group">
              <label>Senha</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Sua senha"
              />
            </div>
          </div>
          <button 
            className="btn btn-primary" 
            onClick={handleLogin}
            disabled={!username || !password}
          >
            <FaSignInAlt /> {isBrowserReady ? 'Fazer Login' : 'Abrir Navegador e Login'}
          </button>
          <p className="help-text">
            💡 Suas credenciais são salvas localmente para facilitar o próximo login.
          </p>
        </div>
      )}

      {/* Contas Alvo */}
      <div className="card">
        <h2><FaUserPlus /> Contas Alvo</h2>
        <p style={{ color: '#666', marginBottom: '16px' }}>
          Adicione contas do Instagram cujos seguidores você deseja seguir.
          O bot vai automaticamente seguir pessoas que seguem essas contas.
        </p>
        
        <div className="form-group">
          <label>Nova conta (sem @)</label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="text"
              value={newAccount}
              onChange={(e) => setNewAccount(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && addTargetAccount()}
              placeholder="Ex: chefbr"
            />
            <button className="btn btn-primary" onClick={addTargetAccount}>
              Adicionar
            </button>
          </div>
        </div>

        {targetAccounts.length > 0 && (
          <div className="accounts-list">
            {targetAccounts.map((account, index) => (
              <div key={index} className="account-tag">
                <span>@{account}</span>
                <button onClick={() => removeTargetAccount(account)}>
                  <FaTrash />
                </button>
              </div>
            ))}
          </div>
        )}
        
        {targetAccounts.length === 0 && (
          <p style={{ color: '#999', fontStyle: 'italic' }}>
            Nenhuma conta adicionada ainda.
          </p>
        )}
      </div>

      {/* Whitelist de Contas (NÃO unfollow) */}
      <div className="card">
        <h2><FaUserShield /> Whitelist - Não Deixar de Seguir</h2>
        <p style={{ color: '#666', marginBottom: '16px' }}>
          Adicione contas que NUNCA devem ser deixadas de seguir. 
          Estas contas serão protegidas mesmo após o período de dias configurado.
          Útil para amigos, parceiros comerciais ou contas importantes.
        </p>
        
        <div className="form-group">
          <label>Nova conta na whitelist (sem @)</label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="text"
              value={newWhitelistAccount}
              onChange={(e) => setNewWhitelistAccount(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && addWhitelistAccount()}
              placeholder="Ex: melhor_amigo"
            />
            <button className="btn btn-primary" onClick={addWhitelistAccount}>
              Adicionar
            </button>
          </div>
        </div>

        {whitelistAccounts.length > 0 && (
          <div className="accounts-list">
            {whitelistAccounts.map((account, index) => (
              <div key={index} className="account-tag" style={{ backgroundColor: '#d4edda', borderColor: '#c3e6cb' }}>
                <span>@{account}</span>
                <button onClick={() => removeWhitelistAccount(account)}>
                  <FaTrash />
                </button>
              </div>
            ))}
          </div>
        )}
        
        {whitelistAccounts.length === 0 && (
          <p style={{ color: '#999', fontStyle: 'italic' }}>
            Nenhuma conta na whitelist ainda.
          </p>
        )}
      </div>

      {/* Configurações */}
      <div className="card">
        <h2><FaCog /> Configurações</h2>
        <div className="form-row">
          <div className="form-group">
            <label>Max follows por dia</label>
            <input
              type="number"
              value={config.maxFollowsPerDay}
              onChange={(e) => setConfig({ ...config, maxFollowsPerDay: parseInt(e.target.value) })}
              min="1"
              max="200"
            />
          </div>
          <div className="form-group">
            <label>Max unfollows por dia</label>
            <input
              type="number"
              value={config.maxUnfollowsPerDay}
              onChange={(e) => setConfig({ ...config, maxUnfollowsPerDay: parseInt(e.target.value) })}
              min="1"
              max="200"
            />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label>Delay mínimo entre follows (ms)</label>
            <input
              type="number"
              value={config.followDelayMin}
              onChange={(e) => setConfig({ ...config, followDelayMin: parseInt(e.target.value) })}
              min="1000"
            />
          </div>
          <div className="form-group">
            <label>Delay máximo entre follows (ms)</label>
            <input
              type="number"
              value={config.followDelayMax}
              onChange={(e) => setConfig({ ...config, followDelayMax: parseInt(e.target.value) })}
              min="1000"
            />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label>Dias para deixar de seguir</label>
            <input
              type="number"
              value={config.unfollowAfterDays}
              onChange={(e) => setConfig({ ...config, unfollowAfterDays: parseInt(e.target.value) })}
              min="1"
              max="365"
            />
            <p style={{ fontSize: '12px', color: '#666', marginTop: '4px' }}>
              Número de dias que o bot aguarda antes de deixar de seguir um usuário
            </p>
          </div>
        </div>
        <button className="btn btn-secondary" onClick={saveConfig}>
          <FaCog /> Salvar Configurações
        </button>
      </div>

      {/* Controle do Bot */}
      <div className="card">
        <h2><FaRobot /> Controle do Bot</h2>
        <div className="btn-group" style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
          {!isBotRunning ? (
            <button
              className="btn btn-success"
              onClick={startBot}
              disabled={!isLoggedIn || targetAccounts.length === 0}
            >
              <FaPlay /> Iniciar Bot
            </button>
          ) : (
            <button
              className="btn btn-danger"
              onClick={stopBot}
            >
              <FaStop /> Parar Bot
            </button>
          )}
          
          {!isUnfollowNonFollowersRunning ? (
            <button
              className="btn btn-warning"
              onClick={startUnfollowNonFollowers}
              disabled={!isLoggedIn}
              style={{ backgroundColor: '#f39c12', borderColor: '#e67e22' }}
            >
              <FaUserMinus /> Deixar de Seguir Quem Não Me Segue
            </button>
          ) : (
            <button
              className="btn btn-danger"
              onClick={stopBot}
            >
              <FaStop /> Parar
            </button>
          )}
        </div>
        
        {(!isLoggedIn || targetAccounts.length === 0) && (
          <p className="help-text">
            {!isLoggedIn 
              ? '⚠️ Faça login no Instagram primeiro' 
              : '⚠️ Adicione pelo menos uma conta alvo'}
          </p>
        )}
      </div>

      {/* Logs */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h2 style={{ margin: 0, border: 'none' }}>📋 Logs</h2>
          <button className="btn btn-secondary" onClick={clearLogs} style={{ padding: '6px 12px', fontSize: '12px' }}>
            Limpar
          </button>
        </div>
        <div className="logs-container">
          {logs.length === 0 ? (
            <div style={{ color: '#666', textAlign: 'center', padding: '20px' }}>
              Nenhum log ainda. Inicie o navegador e faça login.
            </div>
          ) : (
            logs.map((log, index) => (
              <div key={index} className={`log-entry ${log.type}`}>
                <span className="log-time">[{log.timestamp}]</span>
                {log.message}
              </div>
            ))
          )}
          <div ref={logsEndRef} />
        </div>
      </div>
    </div>
  );
}

export default App;
