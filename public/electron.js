const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const puppeteer = require('puppeteer-core');
const puppeteerExtra = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const Store = require('electron-store');

// Ativa o plugin stealth para evitar detecção
puppeteerExtra.use(StealthPlugin());

// Configurações do aplicativo
const fs = require('fs');
const buildPath = path.join(__dirname, '../build/index.html');
const hasBuild = fs.existsSync(buildPath);
let isDev = !hasBuild; // Se não tem build, usa modo dev
let store;

// Inicializa o store após o app estar pronto
function initStore() {
  store = new Store({
    defaults: {
      config: {
        maxFollowsPerDay: 150,
        maxUnfollowsPerDay: 150,
        unfollowAfterDays: 3,
        followDelayMin: 5000,
        followDelayMax: 60000,
        skipPrivate: true
      },
      targetAccounts: [],
      whitelistAccounts: [], // Lista de contas que não devem ser unfollowed
      followedUsers: [], // { username, followedAt }
      isRunning: false,
      username: '',
      password: ''
    }
  });
}

console.log('Instagram Auto Bot starting...');

// Variáveis globais do navegador
let browser = null;
let page = null;

// Logs do aplicativo
const logs = [];

// Função para gerar delay randômico entre min e max (em milissegundos)
function getRandomDelay(minMs = 5000, maxMs = 60000) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

// Função auxiliar para executar operações com retry e backoff exponencial
async function executeWithRetry(operation, options = {}) {
  const maxRetries = options.maxRetries || 3;
  const baseDelay = options.baseDelay || 2000;
  const maxDelay = options.maxDelay || 60000;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      // Verifica se é erro de timeout
      const isTimeout = error.message && (
        error.message.includes('TimeoutError') ||
        error.message.includes('Protocol.callFunctionOn timed out') ||
        error.message.includes('Runtime.callFunctionOn timed out') ||
        error.message.includes('Navigation timeout') ||
        error.message.includes('timed out')
      );
      
      if (isTimeout) {
        log(`Timeout detectado na tentativa ${attempt}/${maxRetries}: ${error.message}`);
      } else {
        log(`Erro na tentativa ${attempt}/${maxRetries}: ${error.message}`);
      }
      
      if (attempt < maxRetries) {
        // Backoff exponencial com jitter
        const delay = Math.min(baseDelay * Math.pow(2, attempt - 1) + Math.random() * 5000, maxDelay);
        log(`Aguardando ${Math.round(delay/1000)}s antes de retry...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  
  throw new Error(`Operação falhou após ${maxRetries} tentativas`);
}

// Função para fazer scroll no modal de seguidores
async function scrollFollowersModal(page, maxScrolls = 50) {
  log(`Iniciando scroll no modal (máx: ${maxScrolls} scrolls)...`);
  
  // Define número aleatório de scrolls (entre 7 e 31) para comportamento mais humano
  const minScrolls = 3;
  const maxScrollsLimit = 11;
  const actualMaxScrolls = Math.floor(Math.random() * (maxScrollsLimit - minScrolls + 1)) + minScrolls;
  log(`Número de scrolls definidos: ${actualMaxScrolls} (aleatório entre ${minScrolls} e ${maxScrollsLimit})`);
  
  let scrollCount = 0;
  let lastUserCount = 0;
  let noChangeCount = 0;
  
  // Espera o modal abrir
  await new Promise(r => setTimeout(r, 2000));
  
  while (scrollCount < actualMaxScrolls) {
    try {
      // ABORDAGEM DIFERENTE: Foca no modal primeiro, depois usa keyboard
      
      // 1. Clica no modal para dar foco
      await page.evaluate(() => {
        const dialog = document.querySelector('div[role="dialog"]');
        if (dialog) dialog.focus();
      });
      await new Promise(r => setTimeout(r, 300));
      
      // 2. Tenta usar PageDown repetidamente (mais confiável que mouse wheel)
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('PageDown');
        await new Promise(r => setTimeout(r, 200));
      }
      
      // 3. Se ainda não encontrou scroll, tenta mouse wheel no centro do modal
      const modal = await page.$('div[role="dialog"]');
      if (modal) {
        const box = await modal.boundingBox();
        if (box) {
          await page.mouse.move(box.x + box.width/2, box.y + box.height/2);
          await page.mouse.wheel({ deltaY: 1500 });
        }
      }
      
    } catch (e) {
      log(`Erro no scroll: ${e.message}`);
    }
    
    // Espera carregar mais usuários
    await new Promise(r => setTimeout(r, 3000));
    
    // Conta usuários atuais DEPOIS do scroll
    const currentUsers = await page.evaluate(() => {
      const dialog = document.querySelector('div[role="dialog"]');
      if (!dialog) return 0;
      
      // Procura TODOS os links no dialog - abordagem mais ampla
      const links = dialog.querySelectorAll('a[href]');
      const users = [];
      const seen = new Set();
      
      for (const link of links) {
        const href = link.getAttribute('href');
        // Padrão: /username/ (não inclui /followers/ ou /following/)
        if (href && href.match(/^\/[a-zA-Z0-9._]+\/$/) && 
            !href.includes('/followers/') && 
            !href.includes('/following/') &&
            !href.includes('/explore/') &&
            !href.includes('/direct/')) {
          const username = href.replace(/\//g, '');
          if (username && !seen.has(username) && username.length > 0) {
            seen.add(username);
            users.push(username);
          }
        }
      }
      
      return users.length;
    });
    
    scrollCount++;
    log(`Scroll ${scrollCount}/${actualMaxScrolls}: ${currentUsers} usuários`);
    
    // Se a quantidade aumentou, continua
    if (currentUsers > lastUserCount) {
      noChangeCount = 0;
    } else {
      noChangeCount++;
    }
    
    // Se não mudou por 5 scrolls consecutivos, para
    if (noChangeCount >= 5 && currentUsers > 20) {
      log('Chegou ao fim da lista de seguidores (sem novas cargas)');
      break;
    }
    
    lastUserCount = currentUsers;
  }
  
  log(`Scroll concluído! Total: ${scrollCount} scrolls, ${lastUserCount} usuários`);
  return scrollCount;
}

// Função auxiliar para navegar com retry e tratamento de erro
async function navigateWithRetry(page, url, options = {}) {
  const maxRetries = 3;
  const defaultOptions = {
    waitUntil: 'networkidle2',
    timeout: 60000 // Aumentado para 60 segundos
  };
  
  const mergedOptions = { ...defaultOptions, ...options };
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      log(`Navegando para ${url} (tentativa ${attempt}/${maxRetries})`);
      await page.goto(url, mergedOptions);
      return true;
    } catch (error) {
      // Verifica se é erro de timeout
      const isTimeout = error.message && (
        error.message.includes('TimeoutError') ||
        error.message.includes('Protocol.callFunctionOn timed out') ||
        error.message.includes('Runtime.callFunctionOn timed out') ||
        error.message.includes('Navigation timeout') ||
        error.message.includes('timed out')
      );
      
      if (isTimeout) {
        log(`Timeout na navegação (tentativa ${attempt}/${maxRetries}): ${error.message}`);
      } else {
        log(`Erro na navegação (tentativa ${attempt}/${maxRetries}): ${error.message}`);
      }
      
      if (attempt < maxRetries) {
        // Backoff exponencial
        const delay = 2000 * Math.pow(2, attempt - 1) + Math.random() * 3000;
        log(`Aguardando ${Math.round(delay/1000)}s antes de retry...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  log(`Falha ao navegar para ${url} após ${maxRetries} tentativas`);
  return false;
}

function log(message, type = 'info') {
  const timestamp = new Date().toLocaleString('pt-BR');
  const logEntry = { timestamp, message, type };
  
  // Evita duplicatas (compara com últimos 3 logs)
  const recentLogs = logs.slice(-3);
  if (recentLogs.some(l => l.message === message)) {
    return;
  }
  
  logs.push(logEntry);
  
  // Limita logs a 500 entradas
  if (logs.length > 500) logs.shift();
  
  // Envia para o frontend
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log', logEntry);
  }
  
  console.log(`[${type.toUpperCase()}] ${message}`);
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: !isDev
    },
    title: 'Instagram Auto Bot'
  });

  const url = isDev ? 'http://localhost:3001' : `file://${path.join(__dirname, '../build/index.html')}`;
  mainWindow.loadURL(url);

  if (isDev) {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  
  log('Janela principal criada');
}

app.whenReady().then(() => {
  // isDev já foi definido acima baseado na existência do build
  initStore();
  createWindow();
  
  log(`App iniciada em modo: ${isDev ? 'desenvolvimento' : 'produção'}`);
  
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// ==========================================
// FUNÇÕES DO BOT
// ==========================================

// Inicializa o navegador
async function initBrowser() {
  log('Inicializando navegador...');
  
  const userDataDir = path.join(app.getPath('userData'), 'instagram-profile-' + Date.now());
  
  // Procura o Chrome em múltiplos caminhos
  const chromePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe'
  ];
  
  let executablePath = null;
  for (const p of chromePaths) {
    try {
      if (p && fs.existsSync(p)) {
        executablePath = p;
        break;
      }
    } catch(e) {
      // Continua para o próximo caminho
    }
  }
  
  if (!executablePath) {
    // Tenta encontrar o Chrome usando where (Windows)
    try {
      const { execSync } = require('child_process');
      const result = execSync('where chrome', { encoding: 'utf8' });
      const lines = result.split('\n').filter(l => l.trim());
      if (lines.length > 0) {
        executablePath = lines[0].trim();
      }
    } catch(e) {
      log('Chrome não encontrado nos caminhos padrão', 'error');
    }
  }
  
  if (!executablePath) {
    log('Erro: Chrome não encontrado. Instale o Google Chrome.', 'error');
    return false;
  }
  
  log(`Usando Chrome em: ${executablePath}`);
  
  // Configurações de timeout aumentadas
  const defaultTimeout = 180000; // 3 minutos
  const defaultNavigationTimeout = 300000; // 5 minutos
  
  try {
    // Cria o diretório de dados do usuário se não existir
    if (!fs.existsSync(userDataDir)) {
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    
    log('Iniciando processo do Chrome...');
    
    // Tentar sem userDataDir primeiro
    const launchOptions = {
      executablePath,
      headless: false,
      timeout: 120000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--disable-gpu',
        '--no-first-run'
      ]
    };
    
    log('Options: ' + JSON.stringify({ executablePath, headless: false }));
    
    browser = await puppeteerExtra.launch(launchOptions);
    
    log('Aguardando navegador inicializar...');
    await new Promise(r => setTimeout(r, 3000));
    
    const pages = await browser.pages();
    if (pages.length > 0) {
      page = pages[0];
    } else {
      page = await browser.newPage();
    }
    
    page.setDefaultTimeout(defaultTimeout);
    page.setDefaultNavigationTimeout(defaultNavigationTimeout);
    
    // Remove detection flags
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', {
        get: () => undefined,
      });
    });
    
    log('Navegador inicializado com sucesso!');
    return true;
  } catch (error) {
    log(`Erro ao inicializar navegador: ${error.message}`, 'error');
    log(`Stack: ${error.stack}`, 'error');
    return false;
  }
}

// Login no Instagram
async function loginInstagram(username, password) {
  log(`Iniciando login no Instagram com usuário: ${username}`);
  
  // Salva as credenciais
  store.set('username', username);
  store.set('password', password);
  
  if (!page) {
    log('Página não existe. Inicialize o navegador primeiro.', 'error');
    return { success: false, message: 'Navegador não inicializado' };
  }
  
  try {
    log('Aguardando página carregar...');
    await new Promise(r => setTimeout(r, 3000));
    
    const loginUrl = 'https://www.instagram.com/accounts/login/';
    log(`Navegando para: ${loginUrl}`);
    
    await page.goto(loginUrl, {
      waitUntil: 'load',
      timeout: 60000
    });
    
    await page.waitForSelector('input[name="email"]', { timeout: 30000 });
    
    await page.type('input[name="email"]', username, { delay: 100 });
    await page.type('input[name="pass"]', password, { delay: 100 });
    
    await new Promise(r => setTimeout(r, 2000));
    
    await page.click('div[aria-label="Log In"]');
    
    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 });
    
    const currentUrl = page.url();
    if (currentUrl.includes('instagram.com')) {
      log('Login realizado com sucesso!');
      return { success: true, message: 'Login realizado com sucesso!' };
    } else {
      log('Falha no login. Verifique suas credenciais.', 'error');
      return { success: false, message: 'Falha no login' };
    }
  } catch (error) {
    log(`Erro no login: ${error.message}`, 'error');
    return { success: false, message: error.message };
  }
}

// Verifica se está logado
async function checkLogin() {
  try {
    await page.goto('https://www.instagram.com/', {
      waitUntil: 'networkidle2',
      timeout: 30000
    });
    
    const username = store.get('username', '');
    const profileButton = await page.$(`a[href="/${username}/"]`);
    return !!profileButton;
  } catch (error) {
    return false;
  }
}

// Verifica se já está seguindo um usuário (Following ou Requested)
async function isFollowing(userUsername) {
  try {
    await page.goto(`https://www.instagram.com/${userUsername}/`, {
      waitUntil: 'networkidle2',
      timeout: 30000
    });
    
    // Procura botão "Following" ou "Requested" ou "Follow"
    const button = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const followingBtn = buttons.find(b => b.textContent.trim() === 'Following');
      const requestedBtn = buttons.find(b => b.textContent.trim() === 'Requested');
      if (requestedBtn) return 'Requested';
      return followingBtn ? 'Following' : 'Follow';
    });
    
    return button === 'Following' || button === 'Requested';
  } catch (error) {
    return false;
  }
}

// Segue um único usuário
async function followSingleUser(userUsername) {
  try {
    // Vai para o perfil do usuário
    const navigated = await navigateWithRetry(page, `https://www.instagram.com/${userUsername}/`);
    if (!navigated) {
      log(`Erro ao carregar perfil de ${userUsername}, pulando...`, 'error');
      return { success: false, error: 'Navigation failed' };
    }
    
    // Espera um pouco
    await new Promise(r => setTimeout(r, 1500));
    
    // Verifica se já está seguindo (Following ou Requested)
    const alreadyFollowing = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const followingBtn = buttons.find(b => b.textContent.trim() === 'Following');
      const requestedBtn = buttons.find(b => b.textContent.trim() === 'Requested');
      return !!followingBtn || !!requestedBtn;
    });
    
    if (alreadyFollowing) {
      log(`Já está seguindo ${userUsername} ou solicitação enviada`);
      return { success: true, alreadyFollowing: true };
    }
    
    // Clica no botão Follow
    const followClicked = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const followBtn = buttons.find(b => b.textContent.trim() === 'Follow');
      if (followBtn) {
        followBtn.click();
        return true;
      }
      return false;
    });
    
    if (followClicked) {
      log(`Seguiu ${userUsername}`);
      return { success: true, followed: true };
    }
    
    return { success: false };
  } catch (error) {
    log(`Erro ao seguir ${userUsername}: ${error.message}`, 'error');
    return { success: false, error: error.message };
  }
}

// Interage com usuário: story + like
async function interactWithUser(userUsername) {
  try {
    log(`Iniciando interação com ${userUsername}...`);
    
    // Vai para o perfil
    await navigateWithRetry(page, `https://www.instagram.com/${userUsername}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });
    await new Promise(r => setTimeout(r, 2000));
    
    // 1. Tentar assistir Story
    log(`Verificando story de ${userUsername}...`);
    
    // Usa apenas o seletor que funciona
    const storyOpened = await page.evaluate(() => {
      const el = document.querySelector('header img[alt*="profile"]');
      if (el) {
        el.click();
        return true;
      }
      return false;
    });
    
    if (storyOpened) {
      await new Promise(r => setTimeout(r, 2000));
      
      // Verifica se story abriu
      const isStoryOpen = await page.evaluate(() => {
        return document.querySelector('div[role="dialog"]') !== null || 
               document.querySelector('canvas') !== null ||
               document.querySelector('video') !== null;
      });
      
      if (isStoryOpen) {
        const storyTime = Math.floor(Math.random() * 15000) + 15000;
        log(`Assistindo story por ${Math.round(storyTime/1000)}s...`);
        await new Promise(r => setTimeout(r, storyTime));
        await page.keyboard.press('Escape');
        await new Promise(r => setTimeout(r, 500));
      }
    } else {
      log(`Story não disponível para ${userUsername}`);
    }
    
    // Volta ao perfil
    await navigateWithRetry(page, `https://www.instagram.com/${userUsername}/`);
    await new Promise(r => setTimeout(r, 1500));
    
    // 2. Curtir posts (1 a 5 posts aleatórios, incluindo Reels)
    log(`Curtindo posts de ${userUsername}...`);
    
    // Gera número aleatório de posts para curtir (1 a 5)
    const numPostsToLike = Math.floor(Math.random() * 5) + 1;
    log(`Curtindo ${numPostsToLike} posts...`);
    
    // Coleta todos os links de posts (incluindo /p/ e /reel/)
    const allPosts = await page.evaluate(() => {
      // Procura tanto posts normais quanto reels
      const postLinks = document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]');
      const urls = [];
      for (const link of postLinks) {
        const href = link.getAttribute('href');
        if (href && !urls.includes(href)) {
          urls.push(href);
        }
      }
      return urls;
    });
    
    if (allPosts.length === 0) {
      log(`Nenhum post encontrado para ${userUsername}`);
    } else {
      // Embaralha os posts e pega os primeiros N
      const shuffledPosts = allPosts.sort(() => Math.random() - 0.5);
      const postsToLike = shuffledPosts.slice(0, Math.min(numPostsToLike, allPosts.length));
      
      let likedCount = 0;
      for (const postUrl of postsToLike) {
        try {
          // Vai para o post
          await page.goto(`https://www.instagram.com${postUrl}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000
          });
          await new Promise(r => setTimeout(r, 1500));
          
          // Verifica se já está curtido
          const isLiked = await page.evaluate(() => {
            // Procura heart filled (já curtido)
            const filledHeart = document.querySelector('svg[aria-label="Like"]') ||
                               document.querySelector('svg[aria-label="Curtir"]');
            if (filledHeart) {
              // Verifica se é o heart filled ou outline
              const parent = filledHeart.closest('div[role="button"]') || filledHeart.parentElement;
              if (parent) {
                const svg = parent.querySelector('svg');
                if (svg && svg.getAttribute('fill') === 'true') {
                  return true; // Já curtido
                }
              }
            }
            return false;
          });
          
          if (!isLiked) {
            // Clica para curtir
            const liked = await page.evaluate(() => {
              // Procura o botão de like (svg com aria-label "Like" ou "Curtir")
              const likeBtn = document.querySelector('svg[aria-label="Like"]') || 
                             document.querySelector('svg[aria-label="Curtir"]');
              if (likeBtn) {
                const btn = likeBtn.closest('div[role="button"]') || likeBtn.parentElement;
                if (btn) {
                  btn.click();
                  return true;
                }
              }
              return false;
            });
            
            if (liked) {
              likedCount++;
              log(`Curtiu post: ${postUrl}`);
              // Delay randômico entre cada like
              await new Promise(r => setTimeout(r, getRandomDelay(1000, 3000)));
            }
          } else {
            log(`Post já curtido: ${postUrl}`);
          }
          
        } catch (e) {
          log(`Erro ao curtir post ${postUrl}: ${e.message}`);
        }
      }
      
      log(`Curtiu ${likedCount} posts de ${userUsername}`);
    }
    
    return { success: true };
    
  } catch (error) {
    log(`Erro ao interagir com ${userUsername}: ${error.message}`, 'error');
    return { success: false, error: error.message };
  }
}

// Segue usuários de uma conta específica (versão lenta e segura)
async function followUsersFromAccount(accountName, maxFollows = 20) {
  log(`Seguindo usuários da conta: ${accountName}`);
  
  const config = store.get('config', {});
  const skipPrivate = config.skipPrivate !== false;
  const delayMin = config.followDelayMin || 5000;
  const delayMax = config.followDelayMax || 60000;
  
  try {
    // Navega para a página do usuário
    const navSuccess = await navigateWithRetry(page, `https://www.instagram.com/${accountName}/`);
    if (!navSuccess) {
      log('Não foi possível carregar a página da conta');
      return { success: false, message: 'Falha ao carregar página' };
    }
    
    // Espera carregar a página
    await new Promise(r => setTimeout(r, 3000));
    
    // Tenta encontrar o link de seguidores (busca por texto caso o href não seja direto)
    const followersLinkExists = await page.evaluate((account) => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      // Primeiro: procura pelo href direto (compatibilidade)
      const directLink = links.find(link => link.getAttribute('href') === `/${account}/followers/`);
      if (directLink) return true;
      // Segundo: procura por link que contém texto "followers" ou "seguidores"
      const textLink = links.find(link => {
        const text = link.textContent.toLowerCase();
        return text.includes('followers') || text.includes('seguidores');
      });
      return !!textLink;
    }, accountName);
    
    if (!followersLinkExists) {
      log('Link de seguidores não encontrado');
      return { success: false, message: 'Link de seguidores não encontrado' };
    }
    
    // Clica no link de seguidores (busca por texto ou href)
    await page.evaluate((account) => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      // Primeiro tenta pelo href direto
      let link = links.find(l => l.getAttribute('href') === `/${account}/followers/`);
      // Se não encontrou, busca pelo texto
      if (!link) {
        link = links.find(l => {
          const text = l.textContent.toLowerCase();
          return text.includes('followers') || text.includes('seguidores');
        });
      }
      if (link) link.click();
    }, accountName);
    
    // Aguarda abrir o modal de seguidores com retry
    let modalLoaded = false;
    for (let retry = 0; retry < 3 && !modalLoaded; retry++) {
      try {
        modalLoaded = await page.waitForSelector('div[role="dialog"]', { timeout: 15000 }).then(() => true).catch(() => false);
        if (!modalLoaded) await new Promise(r => setTimeout(r, 2000));
      } catch(e) {
        modalLoaded = false;
      }
    }
    
    if (!modalLoaded) {
      log('Não foi possível carregar a lista de seguidores inicialmente');
      return { success: false, message: 'Falha ao carregar seguidores' };
    }
    
    // Espera um pouco para carregar os primeiros seguidores
    await new Promise(r => setTimeout(r, 3000));
    
    // FAZ SCROLL NO MODAL PARA CARREGAR MAIS SEGUIDORES
    // Usa mouse wheel do Puppeteer (mais confiável)
    await scrollFollowersModal(page);
    
    let followedCount = 0;
    let attempts = 0;
    const maxAttempts = maxFollows * 3;
    const followedUsers = store.get('followedUsers', []);
    
    while (followedCount < maxFollows && attempts < maxAttempts && store.get('isRunning', false)) {
      try {
        // Tenta encontrar o modal de seguidores
        let modalVisibleLoop = false;
        try {
          modalVisibleLoop = await page.waitForSelector('div[role="dialog"]', { timeout: 10000 }).then(() => true).catch(() => false);
        } catch(e) {
          modalVisibleLoop = false;
        }
        
        if (!modalVisibleLoop) {
          // Tenta recarregar a página de seguidores
          log('Modal não carregou, tentando novamente...');
          await page.goto(`https://www.instagram.com/${accountName}/followers/`, {
            waitUntil: 'networkidle2',
            timeout: 60000
          });
          await new Promise(r => setTimeout(r, 3000));
          
          try {
            modalVisible = await page.waitForSelector('div[role="dialog"]', { timeout: 15000 }).then(() => true).catch(() => false);
          } catch(e) {
            modalVisible = false;
          }
          
          if (!modalVisible) {
            log('Não foi possível carregar a lista de seguidores');
            attempts++;
            continue;
          }
        }
        // Pega a lista de usernames visíveis no modal de seguidores
        // Usa abordagem simples: pega todos os links do dialog
        const usersData = await page.evaluate(() => {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return [];
          
          // Procura TODOS os links no dialog - abordagem simples e confiável
          const links = dialog.querySelectorAll('a[href]');
          const users = [];
          const seen = new Set();
          
          for (const link of links) {
            const href = link.getAttribute('href');
            // Padrão: /username/ (não inclui /followers/ ou /following/)
            // Aceita qualquer username, incluindo números
            if (href && href.match(/^\/[a-zA-Z0-9._]+\/$/) && 
                !href.includes('/followers/') && 
                !href.includes('/following/') &&
                !href.includes('/explore/') &&
                !href.includes('/direct/')) {
              const username = href.replace(/\//g, '');
              if (username && !seen.has(username) && username.length > 0) {
                seen.add(username);
                users.push(username);
              }
            }
          }
          return users; // Retorna todos os usuários encontrados
        });
        
        log(`Encontrados ${usersData.length} usuários na lista (após scroll)`);;
        
        if (usersData.length === 0) {
          log('Nenhum usuário encontrado, tentando novamente...');
          attempts++;
          continue;
        }
        
        // Processa cada usuário
        for (const userUsername of usersData) {
          if (followedCount >= maxFollows || !store.get('isRunning', false)) break;
          
          // Não pula ninguém na extração
          // A verificação de botão será feita ao visitar o perfil
          
          // Clica no nome do usuário para ir ao perfil
          try {
            await page.goto(`https://www.instagram.com/${userUsername}/`, {
              waitUntil: 'domcontentloaded',
              timeout: 90000 // Aumentado para 90 segundos
            });
            
            await new Promise(r => setTimeout(r, 2000));
            
            // Verifica se é conta privada e se devemos pular
            if (skipPrivate) {
              const isPrivate = await page.evaluate(() => {
                const h2 = document.querySelector('h2');
                return h2 && h2.textContent.includes('Private');
              });
              
              if (isPrivate) {
                log(`Pulando ${userUsername} (conta privada)`);
                attempts++;
                continue;
              }
            }
            
            // Verifica o que aparece no botão (procura em todo o conteúdo do botão)
            const buttonText = await page.evaluate(() => {
              const buttons = Array.from(document.querySelectorAll('button'));
              
              for (const btn of buttons) {
                // Pega TODO o texto dentro do botão, incluindo elementos filhos
                const text = btn.textContent.trim().toLowerCase().replace(/\s+/g, ' ');
                
                // Following pode aparecer de diferentes formas
                if (text.includes('following') || text.includes('seguindo')) {
                  return 'following';
                }
                // Requested para contas privadas
                if (text.includes('requested') || text.includes('solicitação')) {
                  return 'requested';
                }
                if (text.includes('follow back') || text.includes('seguir de volta')) {
                  return 'followback';
                }
                if (text === 'follow' || text.includes('seguir')) {
                  return 'follow';
                }
              }
              return 'unknown';
            });
            
            // Log detalhado para debug
            log(`Botão detectado para ${userUsername}: ${buttonText}`);
            
            // Se não reconheceu o botão, ainda assim tenta interagir
            if (buttonText === 'unknown') {
              log(`Botão não reconhecido para ${userUsername}, tentando interagir mesmo assim...`);
              try {
                await interactWithUser(userUsername);
              } catch(e) {
                log(`Erro na interação: ${e.message}`, 'error');
              }
            } else if (buttonText === 'not_found') {
              // Botão não encontrado - conta não existe ou foi removida - remove do histórico
              log(`Botão não encontrado para ${userUsername}, removendo da lista...`);
              let followedUsers = store.get('followedUsers', []);
              followedUsers = followedUsers.filter(u => u.username !== userUsername);
              store.set('followedUsers', followedUsers);
            } else if (buttonText === 'follow') {
              // Clica no Follow
              const followed = await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('button'));
                const followBtn = buttons.find(b => b.textContent.trim() === 'Follow');
                if (followBtn) {
                  followBtn.click();
                  return true;
                }
                return false;
              });
              
              if (followed) {
                // Salva no histórico
                followedUsers.push({
                  username: userUsername,
                  followedAt: new Date().toISOString()
                });
                store.set('followedUsers', followedUsers);
                
                followedCount++;
                log(`Seguiu ${followedCount}/${maxFollows}: ${userUsername}`);
                
                // Espera o delay randômico baseado na configuração
                const delayMinValue = delayMin || 5000;
                const delayMaxValue = delayMax || 60000;
                const randomDelay = getRandomDelay(delayMinValue, delayMaxValue);
                log(`Aguardando ${Math.round(randomDelay/1000)}s...`);
                await new Promise(r => setTimeout(r, randomDelay));
              }
            } else if (buttonText === 'following') {
              // Já estamos seguindo - Interage (story + like)
              log(`Já segue ${userUsername}, interagindo...`);
              try {
                await interactWithUser(userUsername);
              } catch(e) {
                log(`Erro na interação: ${e.message}`, 'error');
              }
            } else if (buttonText === 'requested') {
              // Solicitação enviada para conta privada - apenas pula
              log(`${userUsername} já tem solicitação enviada (conta privada), pulando...`);
            } else if (buttonText === 'followback') {
              // O usuário já nos segue - remove do histórico
              log(`${userUsername} já nos segue (Follow Back), removendo da lista...`);
              let followedUsers = store.get('followedUsers', []);
              followedUsers = followedUsers.filter(u => u.username !== userUsername);
              store.set('followedUsers', followedUsers);
            }
            
          } catch (e) {
            log(`Erro ao processar ${userUsername}: ${e.message}`, 'error');
            // Continua para o próximo usuário em vez de parar
          }
          
          attempts++;
        }
        
        // Volta para a lista de seguidores
        await page.goto(`https://www.instagram.com/${accountName}/followers/`, {
          waitUntil: 'networkidle2',
          timeout: 60000
        });
        
        // Aguarda o modal com retry
        let modalVisibleBack = false;
        for (let retry = 0; retry < 3 && !modalVisibleBack; retry++) {
          try {
            modalVisibleBack = await page.waitForSelector('div[role="dialog"]', { timeout: 10000 }).then(() => true).catch(() => false);
            if (!modalVisibleBack) await new Promise(r => setTimeout(r, 2000));
          } catch(e) {
            modalVisibleBack = false;
          }
        }
        
        if (!modalVisibleBack) {
          log('Não foi possível carregar a lista de seguidores, encerrando...');
          break;
        }
        
      } catch (error) {
        log(`Erro no loop: ${error.message}`, 'error');
        // Se for timeout, tenta continuar ao invés de parar
        const isTimeout = error.message && (
          error.message.includes('TimeoutError') ||
          error.message.includes('Runtime.callFunctionOn timed out') ||
          error.message.includes('timed out')
        );
        
        if (isTimeout) {
          log('Timeout detectado, tentando continuar...');
          await new Promise(r => setTimeout(r, 5000)); // Espera 5 segundos antes de continuar
        }
        
        attempts++;
      }
    }
    
    log(`Concluído! Seguiu ${followedCount} usuários de ${accountName}`);
    return { success: true, followed: followedCount };
    
  } catch (error) {
    log(`Erro ao seguir usuários: ${error.message}`, 'error');
    return { success: false, message: error.message };
  }
}

// Deixa de seguir usuários que não seguem de volta
async function unfollowNonFollowers(maxUnfollows = 20) {
  log('Iniciando unfollow de não seguidores...');
  
  const config = store.get('config', {});
  const delayMin = config.unfollowDelayMin || 3000;
  const delayMax = config.unfollowDelayMax || 60000;
  
  try {
    const username = store.get('username', '');
    
    // Vai para seu perfil
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'networkidle2',
      timeout: 60000
    });
    
    // Clica em "Following" (busca por texto)
    await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      // Tenta primeiro por href
      let link = links.find(l => l.getAttribute('href') && l.getAttribute('href').endsWith('/following/'));
      // Se não achou, procura por texto "following" ou "seguindo"
      if (!link) {
        link = links.find(l => {
          const t = l.textContent.toLowerCase();
          return t.includes('following') || t.includes('seguindo');
        });
      }
      if (link) link.click();
    });
    
    // Aguarda carregar a lista
    await page.waitForSelector('div[role="dialog"]', { timeout: 30000 });
    
    let unfollowedCount = 0;
    let attempts = 0;
    const maxAttempts = maxUnfollows * 3;
    
    while (unfollowedCount < maxUnfollows && attempts < maxAttempts && store.get('isRunning', false)) {
      try {
        // Pega lista de usuários que estamos seguindo
        // Abordagem simples: pega todos os links do dialog
        const usersData = await page.evaluate(() => {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return [];
          
          const links = dialog.querySelectorAll('a[href]');
          const users = [];
          const seen = new Set();
          
          for (const link of links) {
            const href = link.getAttribute('href');
            // Aceita qualquer username válido
            if (href && href.match(/^\/[[a-zA-Z0-9._]+\/$/) && 
                !href.includes('/followers/') && 
                !href.includes('/following/') &&
                !href.includes('/explore/') &&
                !href.includes('/direct/')) {
              const username = href.replace(/\//g, '');
              if (username && !seen.has(username) && username.length > 0) {
                seen.add(username);
                users.push(username);
              }
            }
          }
          return users; // Retorna todos os usuários
        });
        
        if (usersData.length === 0) {
          await page.evaluate(() => {
            const dialog = document.querySelector('div[role="dialog"] ul');
            if (dialog) dialog.scrollTop += 500;
          });
          await new Promise(r => setTimeout(r, 1000));
          attempts++;
          continue;
        }
        
        for (const userUsername of usersData) {
          if (unfollowedCount >= maxUnfollows || !store.get('isRunning', false)) break;
          
          const user = userUsername;
          
          // Vai para o perfil do usuário
          await page.goto(`https://www.instagram.com/${user}/`, {
            waitUntil: 'networkidle2',
            timeout: 30000
          });
          
          await new Promise(r => setTimeout(r, 1500));
          
          // Verifica se ele nos segue de volta (Following, Requested ou Follow Back)
          const theyFollowUs = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            // Se tem "Follow Back" ou "Follow" significa que não segue a gente
            const hasFollowBack = buttons.some(b => b.textContent.trim() === 'Follow Back' || b.textContent.trim() === 'Follow');
            // Se tem "Following" significa que nos segue
            const hasFollowing = buttons.some(b => b.textContent.trim() === 'Following' || b.textContent.trim() === 'Requested');
            return hasFollowing && !hasFollowBack;
          });
          
          if (theyFollowUs) {
            log(`${user} nos segue, mantendo`);
          } else {
            // Clica em Following ou Requested -> Unfollow ou Cancel Request
            const unfollowed = await page.evaluate(() => {
              const buttons = Array.from(document.querySelectorAll('button'));
              // Primeiro tenta encontrar "Following" (pode ter ícone junto)
              let actionBtn = buttons.find(b => {
                const text = b.textContent.trim();
                return text.startsWith('Following') || text.includes('Following');
              });
              if (actionBtn) {
                actionBtn.click();
                return true;
              }
              // Se não encontrou, tenta "Requested" (para contas privadas)
              actionBtn = buttons.find(b => {
                const text = b.textContent.trim();
                return text.startsWith('Requested') || text.includes('Requested');
              });
              if (actionBtn) {
                actionBtn.click();
                return true;
              }
              return false;
            });
            
            if (unfollowed) {
              await new Promise(r => setTimeout(r, 500));
              
              // Clica em Unfollow ou Cancel Request
              await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('button'));
                // Primeiro tenta "Unfollow"
                let unfollowBtn = buttons.find(b => b.textContent.trim() === 'Unfollow');
                if (!unfollowBtn) {
                  // Se não encontrou, tenta "Cancel Request" (para contas privadas)
                  unfollowBtn = buttons.find(b => b.textContent.trim() === 'Cancel Request');
                }
                if (unfollowBtn) unfollowBtn.click();
              });
              
              // Remove do histórico
              let followedUsers = store.get('followedUsers', []);
              followedUsers = followedUsers.filter(u => u.username !== user);
              store.set('followedUsers', followedUsers);
              
              unfollowedCount++;
              log(`Deixou de seguir ${unfollowedCount}/${maxUnfollows}: ${user}`);
              
              // Espera o delay randômico baseado na configuração
              const delayMinValue = delayMin || 3000;
              const delayMaxValue = delayMax || 60000;
              const randomDelay = getRandomDelay(delayMinValue, delayMaxValue);
              log(`Aguardando ${Math.round(randomDelay/1000)}s...`);
              await new Promise(r => setTimeout(r, randomDelay));
            }
          }
          
          attempts++;
        }
        
        // Volta para a lista
        await page.goto(`https://www.instagram.com/${username}/following/`, {
          waitUntil: 'networkidle2',
          timeout: 30000
        });
        await page.waitForSelector('div[role="dialog"]', { timeout: 30000 });
        
      } catch (error) {
        log(`Erro no unfollow: ${error.message}`, 'error');
        attempts++;
      }
    }
    
    log(`Concluído! Deixou de seguir ${unfollowedCount} usuários`);
    return { success: true, unfollowed: unfollowedCount };
    
  } catch (error) {
    log(`Erro ao dejar de seguir: ${error.message}`, 'error');
    return { success: false, message: error.message };
  }
}

// Deixa de seguir quem NÃO nos segue (verifica cada seguidor)
async function unfollowNonFollowersBack(maxUnfollows = 50) {
  log('===========================================');
  log('Iniciando: Deixar de seguir quem não me segue');
  log('===========================================');
  
  const config = store.get('config', {});
  const delayMin = config.unfollowDelayMin || 3000;
  const delayMax = config.unfollowDelayMax || 60000;
  const username = store.get('username', '');
  
  log(`Perfil logado: ${username}`);
  
  try {
    // PRIMEIRO: Navega para a página do perfil logado
    log(`Navegando para o perfil de ${username}...`);
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'networkidle2',
      timeout: 60000
    });
    
    // Espera a página carregar
    await new Promise(r => setTimeout(r, 3000));
    
    // Verifica se está na página correta
    const currentUrl = page.url();
    if (!currentUrl.includes(`/${username}/`)) {
      log(`Erro: Não foi possível acessar o perfil de ${username}`, 'error');
      return { success: false, message: 'Não foi possível acessar o perfil' };
    }
    
    log(`Perfil carregado com sucesso: ${currentUrl}`);
    
    // Clica no link de seguidores
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'networkidle2',
      timeout: 60000
    });
    
    await new Promise(r => setTimeout(r, 2000));
    
    // Clica no link de seguidores (busca por href ou texto)
    await page.evaluate((username) => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      // Tenta primeiro pelo href exato
      let link = links.find(l => l.getAttribute('href') === `/${username}/followers/`);
      // Se não achou, procura por texto "followers" ou "seguidores"
      if (!link) {
        link = links.find(l => {
          const t = l.textContent.toLowerCase();
          return t.includes('followers') || t.includes('seguidores');
        });
      }
      if (link) link.click();
    }, username);
    
    // Aguarda abrir o modal de seguidores
    await page.waitForSelector('div[role="dialog"]', { timeout: 30000 });
    await new Promise(r => setTimeout(r, 2000));
    
    // Faz scroll para carregar mais seguidores
    await scrollFollowersModal(page);
    
    // Pega a lista de seguidores
    const followersList = await page.evaluate(() => {
      const dialog = document.querySelector('div[role="dialog"]');
      if (!dialog) return [];
      
      const links = dialog.querySelectorAll('a[href]');
      const users = [];
      const seen = new Set();
      
      for (const link of links) {
        const href = link.getAttribute('href');
        if (href && href.match(/^\/[[a-zA-Z0-9._]+\/$/) && 
            !href.includes('/followers/') && 
            !href.includes('/following/') &&
            !href.includes('/explore/') &&
            !href.includes('/direct/')) {
          const username = href.replace(/\//g, '');
          if (username && !seen.has(username) && username.length > 0) {
            seen.add(username);
            users.push(username);
          }
        }
      }
      return users;
    });
    
    log(`Encontrados ${followersList.length} seguidores para verificar`);
    
    let unfollowedCount = 0;
    let checkedCount = 0;
    const whitelistAccounts = store.get('whitelistAccounts', []);
    
    // Para cada seguidor, verifica se ele nos segue de volta
    for (const follower of followersList) {
      if (unfollowedCount >= maxUnfollows || !store.get('isRunning', false)) break;
      
      // Verifica se está na whitelist
      if (whitelistAccounts.includes(follower)) {
        log(`${follower} está na whitelist, pulando...`);
        continue;
      }
      
      checkedCount++;
      log(`Verificando ${checkedCount}/${followersList.length}: ${follower}`);
      
      // Delay randômico antes de visitar cada perfil (humaniza)
      const randomDelayBeforeVisit = getRandomDelay(2000, 5000);
      await new Promise(r => setTimeout(r, randomDelayBeforeVisit));
      
      try {
        // Vai para o perfil do seguidor
        await page.goto(`https://www.instagram.com/${follower}/`, {
          waitUntil: 'networkidle2',
          timeout: 30000
        });
        
        await new Promise(r => setTimeout(r, 1500));
        
        // Clica no link "Following" (Seguindo) no perfil do usuário
        const followingLinkExists = await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a[href]'));
          // Procura por href que contenha /following/ OU por texto "following"/"seguindo"
          return links.some(link => {
            const href = link.getAttribute('href') || '';
            const text = link.textContent.toLowerCase();
            return href.includes('/following/') || text.includes('following') || text.includes('seguindo');
          });
        });
        
        if (!followingLinkExists) {
          log(`${follower} não tem lista de seguindo, pulando...`);
          continue;
        }
        
        // Clica no link de Following
        await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a[href]'));
          // Tenta primeiro por href
          let followingLink = links.find(link => link.getAttribute('href')?.includes('/following/'));
          // Se não achou, procura por texto
          if (!followingLink) {
            followingLink = links.find(link => {
              const t = link.textContent.toLowerCase();
              return t.includes('following') || t.includes('seguindo');
            });
          }
          if (followingLink) followingLink.click();
        });
        
        // Aguarda o modal abrir
        await page.waitForSelector('div[role="dialog"]', { timeout: 10000 });
        await new Promise(r => setTimeout(r, 1500));
        
        // Procura pelo nosso @username no modal de Following
        const weFollowThem = await page.evaluate((myUsername) => {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return false;
          
          // Procura por links que contenham o username
          const links = dialog.querySelectorAll('a[href]');
          for (const link of links) {
            const href = link.getAttribute('href');
            if (href && href.includes(`/${myUsername}/`)) {
              return true;
            }
          }
          return false;
        }, username);
        
        // Fecha o modal
        await page.keyboard.press('Escape');
        await new Promise(r => setTimeout(r, 500));
        
        if (weFollowThem) {
          log(`${follower} - NOSSEGUIMOS (seguindo de volta)`);
          // Delay randômico após verificar que segue (humaniza)
          const randomDelayAfterCheck = getRandomDelay(1500, 4000);
          await new Promise(r => setTimeout(r, randomDelayAfterCheck));
        } else {
          log(`${follower} - NÃO NOSSEGUE (não segue de volta)`);
          
          // Deixa de seguir este usuário
          // Volta para o perfil dele e clica em Following
          await page.goto(`https://www.instagram.com/${follower}/`, {
            waitUntil: 'networkidle2',
            timeout: 30000
          });
          
          // Delay randômico antes de clicar em Following (humaniza)
          const randomDelayBeforeUnfollow = getRandomDelay(2000, 4500);
          await new Promise(r => setTimeout(r, randomDelayBeforeUnfollow));
          await new Promise(r => setTimeout(r, 1500));
          
          // Clica no botão Following
          const unfollowResult = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            // Primeiro tenta "Following"
            let actionBtn = buttons.find(b => {
              const text = b.textContent.trim();
              return text.startsWith('Following') || text.includes('Following');
            });
            if (actionBtn) {
              actionBtn.click();
              return 'clicked_following';
            }
            // Se não encontrou, tenta "Requested"
            actionBtn = buttons.find(b => {
              const text = b.textContent.trim();
              return text.startsWith('Requested') || text.includes('Requested');
            });
            if (actionBtn) {
              actionBtn.click();
              return 'clicked_requested';
            }
            return 'not_found';
          });
          
          if (unfollowResult !== 'not_found') {
            await new Promise(r => setTimeout(r, 1000));
            
            // Clica em Unfollow ou Cancel Request
            await page.evaluate(() => {
              const buttons = Array.from(document.querySelectorAll('button'));
              let unfollowBtn = buttons.find(b => b.textContent.trim() === 'Unfollow');
              if (!unfollowBtn) {
                unfollowBtn = buttons.find(b => b.textContent.trim() === 'Cancel Request');
              }
              if (unfollowBtn) unfollowBtn.click();
            });
            
            unfollowedCount++;
            log(`DEIXOU DE SEGUIR ${unfollowedCount}/${maxUnfollows}: ${follower}`);
            
            // Delay randômico
            const randomDelay = getRandomDelay(delayMin, delayMax);
            log(`Aguardando ${Math.round(randomDelay/1000)}s...`);
            await new Promise(r => setTimeout(r, randomDelay));
          }
        }
        
      } catch (error) {
        log(`Erro ao processar ${follower}: ${error.message}`, 'error');
      }
    }
    
    log(`===========================================`);
    log(`Concluído! Verificados ${checkedCount} seguidores`);
    log(`Deixou de seguir ${unfollowedCount} usuários que não seguem de volta`);
    log(`===========================================`);
    return { success: true, unfollowed: unfollowedCount, checked: checkedCount };
    
  } catch (error) {
    log(`Erro na função unfollowNonFollowersBack: ${error.message}`, 'error');
    return { success: false, message: error.message };
  }
}

// Deixa de seguir usuários antigos que o bot seguiu
async function unfollowOldFollowed(maxUnfollows = 20) {
  log('Iniciando unfollow de usuários antigos...');
  
  const config = store.get('config', {});
  const daysElapsed = config.unfollowAfterDays || 3;
  const delayMin = config.unfollowDelayMin || 3000;
  const delayMax = config.unfollowDelayMax || 60000;
  
  const followedUsers = store.get('followedUsers', []);
  const whitelistAccounts = store.get('whitelistAccounts', []);
  const now = new Date();
  
  // Log para debug - mostra todos os usuários salvos
  log(`Total de usuários seguidos salvos: ${followedUsers.length}`);
  if (followedUsers.length > 0) {
    log('Usuários seguidos:');
    followedUsers.forEach((u, i) => {
      const daysDiff = Math.floor((now - new Date(u.followedAt)) / (1000 * 60 * 60 * 24));
      log(`  ${i+1}. ${u.username} - seguido há ${daysDiff} dias (${u.followedAt})`);
    });
  }
  
  // Filtra usuários antigos (excluindo whitelist)
  const oldUsers = followedUsers.filter(u => {
    // Se o usuário está na whitelist, não deve ser unfollowed
    if (whitelistAccounts.includes(u.username)) {
      log(`${u.username} está na whitelist, pulando unfollow...`);
      return false;
    }
    const followedAt = new Date(u.followedAt);
    const daysDiff = (now - followedAt) / (1000 * 60 * 60 * 24);
    return daysDiff >= daysElapsed;
  });
  
  log(`Encontrados ${oldUsers.length} usuários para unfollow (após ${daysElapsed} dias)`);
  
  let unfollowedCount = 0;
  
  for (const user of oldUsers) {
    if (unfollowedCount >= maxUnfollows || !store.get('isRunning', false)) break;
    
    try {
      log(`Visitando perfil de ${user.username}...`);
      
      await page.goto(`https://www.instagram.com/${user.username}/`, {
        waitUntil: 'networkidle2',
        timeout: 30000
      });
      
      await new Promise(r => setTimeout(r, 2000));
      
      // Debug: mostra todos os botões encontrados na página
      const allButtons = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        return buttons.map(b => b.textContent.trim()).filter(t => t.length > 0);
      });
      log(`Botões encontrados: ${JSON.stringify(allButtons)}`);
      
      // Verifica o botão e decide ação
      // Se for "Following" ou "Requested" -> faz unfollow
      // Se for "Follow" -> salva no histórico para poder fazer unfollow depois
      // Se for "Follow Back" -> pula (usuário já nos segue)
      let actionResult = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const allTexts = buttons.map(b => b.textContent.trim()).filter(t => t.length > 0);
        console.log('Todos os botões:', allTexts);
        
        // Primeiro verifica se é Follow Back - usuário já nos segue, não precisa fazer nada
        let followBackBtn = buttons.find(b => {
          const text = b.textContent.trim();
          return text.includes('Follow Back');
        });
        if (followBackBtn) {
          return 'user_follows_us';
        }
        
        // Primeiro tenta encontrar "Following" (pode ter ícone junto)
        let actionBtn = buttons.find(b => {
          const text = b.textContent.trim();
          return text.startsWith('Following') || text.includes('Following');
        });
        if (actionBtn) {
          actionBtn.click();
          return 'clicked_following';
        }
        
        // Se não encontrou Following, tenta "Requested" (para contas privadas)
        actionBtn = buttons.find(b => {
          const text = b.textContent.trim();
          return text.startsWith('Requested') || text.includes('Requested');
        });
        if (actionBtn) {
          actionBtn.click();
          return 'clicked_requested';
        }
        
        // Se o botão for "Follow" (não estamos seguindo), salva no histórico
        const followBtn = buttons.find(b => {
          const text = b.textContent.trim();
          return text.startsWith('Follow') || text.includes('Follow');
        });
        if (followBtn) {
          return 'button_follow_not_following';
        }
        
        return 'not_found';
      });

      // Se não conseguiu clicar via evaluate, tenta via page.click() com seletor mais específico
      if (actionResult === 'not_found') {
        try {
          // Tenta clicar no primeiro botão que aparecer (geralmente é o botão de ação)
          await page.click('button', { timeout: 5000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 1000));
          
          // Verifica se o botão mudou para algo diferente
          const newButtonText = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const btn = buttons.find(b => b.textContent.trim().startsWith('Follow'));
            return btn ? btn.textContent.trim() : 'not_found';
          });
          
          if (newButtonText.startsWith('Following') || newButtonText.startsWith('Requested')) {
            actionResult = 'clicked_following_fallback';
          } else if (newButtonText.startsWith('Follow')) {
            actionResult = 'button_follow_not_following';
          }
        } catch(e) {
          log(`Clique alternativo falhou: ${e.message}`);
        }
      } else {
        // Mesmo que o clique via evaluate tenha funcionado, tenta também via page.click() para garantir
        // que o menu abra
        try {
          await page.click('button', { timeout: 3000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 500));
        } catch(e) {}
      }

      log(`Resultado da ação: ${actionResult}`);
      
      // Se o usuário já nos segue (Follow Back), remove do histórico
      if (actionResult === 'user_follows_us') {
        log(`Usuário ${user.username} já nos segue (Follow Back), removendo da lista...`);
        let followedUsers = store.get('followedUsers', []);
        followedUsers = followedUsers.filter(u => u.username !== user.username);
        store.set('followedUsers', followedUsers);
        continue;
      }
      
      // Se o botão não foi encontrado (conta não existe), remove do histórico
      if (actionResult === 'not_found') {
        log(`Botão não encontrado para ${user.username}, removendo da lista...`);
        let followedUsers = store.get('followedUsers', []);
        followedUsers = followedUsers.filter(u => u.username !== user.username);
        store.set('followedUsers', followedUsers);
        continue;
      }
      
      // Se o botão for "Follow" (não estamos seguindo), salva no histórico
      if (actionResult === 'button_follow_not_following') {
        log(`Usuário ${user.username} não está sendo seguido, seguindo agora...`);
        
        // Clica no botão Follow para seguir o usuário
        const followed = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const followBtn = buttons.find(b => {
            const text = b.textContent.trim();
            return text.startsWith('Follow') || text.includes('Follow');
          });
          if (followBtn) {
            followBtn.click();
            return true;
          }
          return false;
        });
        
        if (followed) {
          // Salva o usuário no histórico de seguidos
          let followedUsers = store.get('followedUsers', []);
          // Verifica se já não está na lista
          if (!followedUsers.find(u => u.username === user.username)) {
            followedUsers.push({
              username: user.username,
              followedAt: new Date().toISOString()
            });
            store.set('followedUsers', followedUsers);
            log(`Seguiu ${user.username} e adicionou ao histórico`);
            
            // Espera o delay randômico para simular comportamento humano
            const delayMinValue = delayMin || 5000;
            const delayMaxValue = delayMax || 60000;
            const randomDelay = getRandomDelay(delayMinValue, delayMaxValue);
            log(`Aguardando ${Math.round(randomDelay/1000)}s após seguir...`);
            await new Promise(r => setTimeout(r, randomDelay));
          }
        }
        
        // Pula para o próximo usuário
        continue;
      }
      
      if (actionResult !== 'not_found') {
        log(`Aguardando menu abrir...`);
        // Espera mais tempo para o menu aparecer
        await new Promise(r => setTimeout(r, 3000));
        
        // Tenta verificar se o modal/menu realmente abriu
        // O Instagram mostra um menu após clicar em Following ou Requested
        const menuOpened = await page.evaluate(() => {
          // Procura por elementos que aparecem no menu de unfollow
          const allButtons = Array.from(document.querySelectorAll('button'));
          const allDivs = Array.from(document.querySelectorAll('div'));
          
          // Procura por "Unfollow" OU "Cancel Request" em qualquer elemento
          const unfollowText = [...allButtons, ...allDivs].find(el => 
            el.textContent.trim() === 'Unfollow' || 
            el.textContent.trim().startsWith('Unfollow') ||
            el.textContent.trim() === 'Cancel Request' ||
            el.textContent.trim().startsWith('Cancel Request')
          );
          
          return !!unfollowText;
        });
        
        log(`Menu abriu: ${menuOpened}`);
        
        // Debug: mostra todos os botões após clicar
        const allButtonsAfter = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          return buttons.map(b => b.textContent.trim()).filter(t => t.length > 0);
        });
        log(`Botões após clique: ${JSON.stringify(allButtonsAfter)}`);
        
        // Se o menu não abriu com clique via evaluate, tenta via page.click()
        if (!menuOpened) {
          log('Tentando clique alternativo...');
          try {
            await page.click('button:has-text("Following")', { timeout: 5000 }).catch(() => {});
            await new Promise(r => setTimeout(r, 2000));
          } catch(e) {}
        }
        
        // Clica em Unfollow ou Cancel Request
        // O botão pode estar em um button OU em um div com role="button"
        let unfollowResult = await page.evaluate(() => {
          // Primeiro tenta em buttons
          let buttons = Array.from(document.querySelectorAll('button'));
          let allTexts = buttons.map(b => b.textContent.trim()).filter(t => t.length > 0);
          console.log('Botões (para Unfollow):', allTexts);
          
          // Primeiro tenta "Unfollow"
          let unfollowBtn = buttons.find(b => {
            const text = b.textContent.trim();
            return text === 'Unfollow' || text.startsWith('Unfollow') || text.includes('Unfollow');
          });
          if (unfollowBtn) {
            unfollowBtn.click();
            return 'clicked_unfollow_button';
          }
          
          // Tenta "Cancel Request" (para contas privadas)
          unfollowBtn = buttons.find(b => {
            const text = b.textContent.trim();
            return text === 'Cancel Request' || text.startsWith('Cancel Request') || text.includes('Cancel Request');
          });
          if (unfollowBtn) {
            unfollowBtn.click();
            return 'clicked_cancel_request_button';
          }
          
          // Se não encontrou em buttons, procura em divs com role="button"
          const roleButtonDivs = Array.from(document.querySelectorAll('div[role="button"]'));
          const divWithUnfollow = roleButtonDivs.find(div => {
            const text = div.textContent.trim();
            return text === 'Unfollow' || text.startsWith('Unfollow') || text === 'Cancel Request' || text.startsWith('Cancel Request');
          });
          
          if (divWithUnfollow) {
            console.log('Encontrou Unfollow/Cancel em div[role="button"]');
            divWithUnfollow.click();
            return 'clicked_unfollow_div_role';
          }
          
          // Tenta em qualquer div que contenha "Unfollow" ou "Cancel Request"
          const allDivs = Array.from(document.querySelectorAll('div'));
          const anyDivWithUnfollow = allDivs.find(div => {
            const text = div.textContent.trim();
            return text === 'Unfollow' || text.startsWith('Unfollow') || text === 'Cancel Request' || text.startsWith('Cancel Request');
          });
          
          if (anyDivWithUnfollow) {
            console.log('Encontrou Unfollow/Cancel em div, clicandouário...');
            anyDivWithUnfollow.click();
            return 'clicked_unfollow_div';
          }
          
          return 'not_found';
        });
        
        // Se não encontrou via evaluate, tenta via page.click() com XPath
        if (unfollowResult === 'not_found') {
          try {
            // Tenta clicar usando XPath no texto "Unfollow" ou "Cancel Request"
            await page.click('div[role="button"]:has-text("Unfollow")', { timeout: 3000 }).catch(() => {});
            await new Promise(r => setTimeout(r, 500));
            unfollowResult = 'clicked_via_xpath_unfollow';
          } catch(e) {
            console.log('Clique via XPath Unfollow falhou, tentando Cancel Request...');
            try {
              await page.click('div[role="button"]:has-text("Cancel Request")', { timeout: 3000 }).catch(() => {});
              await new Promise(r => setTimeout(r, 500));
              unfollowResult = 'clicked_via_xpath_cancel';
            } catch(e2) {
              console.log('Clique via XPath Cancel Request falhou:', e2.message);
            }
          }
        }
        
        log(`Resultado unfollow: ${unfollowResult}`);
        
        if (unfollowResult !== 'not_found') {
          // Remove do histórico
          let followedUsers = store.get('followedUsers', []);
          followedUsers = followedUsers.filter(u => u.username !== user.username);
          store.set('followedUsers', followedUsers);
          
          unfollowedCount++;
          log(`Deixou de seguir (antigo) ${unfollowedCount}: ${user.username}`);
          
          // Espera o delay randômico baseado na configuração
          const delayMinValue = delayMin || 3000;
          const delayMaxValue = delayMax || 60000;
          await new Promise(r => setTimeout(r, getRandomDelay(delayMinValue, delayMaxValue)));
        }
      } else {
        log(`Botão não encontrado para ${user.username}, removendo da lista...`);
        
        // Remove o usuário da lista de seguidos (perfil não encontrado ou erro)
        let followedUsersList = store.get('followedUsers', []);
        followedUsersList = followedUsersList.filter(u => u.username !== user.username);
        store.set('followedUsers', followedUsersList);
        log(`Usuário ${user.username} removido da lista de seguidos`);
      }
      
    } catch (error) {
      log(`Erro ao unfollow ${user.username}: ${error.message}`, 'error');
    }
  }
  
  log(`Concluído! Deixou de seguir ${unfollowedCount} usuários antigos`);
  return { success: true, unfollowed: unfollowedCount };
}

// Executa o ciclo completo do bot
async function runBotCycle() {
  const config = store.get('config', {});
  const targetAccounts = store.get('targetAccounts', []);
  const maxFollowsPerDay = config.maxFollowsPerDay || 30;
  const maxUnfollowsPerDay = config.maxUnfollowsPerDay || 30;
  
  log('=== Iniciando ciclo do bot ===');
  
  // PRIMEIRO: Deixa de seguir usuários antigos
  if (store.get('isRunning', false)) {
    log('=== Iniciando unfollow (início do ciclo) ===');
    const unfollowResult = await unfollowOldFollowed(maxUnfollowsPerDay);
    log(`Resultado unfollow: ${unfollowResult.unfollowed || 0} deixou de seguir`);
  }
  
  // DEPOIS: Segue novos usuários
  const shuffledAccounts = [...targetAccounts].sort(() => Math.random() - 0.5);
  for (const account of shuffledAccounts) {
    if (store.get('isRunning', false)) {
      const result = await followUsersFromAccount(account, Math.ceil(maxFollowsPerDay / targetAccounts.length));
      log(`Resultado de ${account}: ${result.followed || 0} seguidos`);
    }
  }
  
  log('=== Ciclo do bot concluído ===');
  return { success: true };
}

// ==========================================
// COMUNICAÇÃO COM O FRONTEND (IPC)
// ==========================================

ipcMain.handle('init-bot', async () => {
  return await initBrowser();
});

ipcMain.handle('login', async (event, { username, password }) => {
  store.set('username', username);
  return await loginInstagram(username, password);
});

ipcMain.handle('check-login', async () => {
  return await checkLogin();
});

ipcMain.handle('start-bot', async () => {
  store.set('isRunning', true);
  return await runBotCycle();
});

ipcMain.handle('stop-bot', async () => {
  store.set('isRunning', false);
  log('Bot parado pelo usuário');
  return { success: true };
});

ipcMain.handle('save-config', async (event, config) => {
  store.set('config', config);
  log('Configurações salvas');
  return { success: true };
});

ipcMain.handle('save-target-accounts', async (event, accounts) => {
  store.set('targetAccounts', accounts);
  log(`Salvo ${accounts.length} contas alvo`);
  return { success: true };
});

ipcMain.handle('save-whitelist-accounts', async (event, accounts) => {
  store.set('whitelistAccounts', accounts);
  log(`Salvo ${accounts.length} contas na whitelist`);
  return { success: true };
});

ipcMain.handle('get-config', async () => {
  return {
    config: store.get('config', {}),
    targetAccounts: store.get('targetAccounts', []),
    whitelistAccounts: store.get('whitelistAccounts', []),
    username: store.get('username', ''),
    password: store.get('password', ''),
    followedUsers: store.get('followedUsers', []),
    isRunning: store.get('isRunning', false)
  };
});

ipcMain.handle('get-logs', async () => {
  return logs;
});

ipcMain.handle('clear-logs', async () => {
  logs.length = 0;
  return { success: true };
});

ipcMain.handle('close-browser', async () => {
  if (browser) {
    await browser.close();
    browser = null;
    page = null;
    log('Navegador fechado');
  }
  return { success: true };
});

ipcMain.handle('unfollow-non-followers-back', async () => {
  store.set('isRunning', true);
  return await unfollowNonFollowersBack(50);
});
