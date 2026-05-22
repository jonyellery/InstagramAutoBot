# Instagram Auto Bot

Bot automatizado para Instagram - Follow/Unfollow

## Descrição

Este projeto é um bot para automatizar ações no Instagram, como seguir e deixar de seguir usuários, construído com Electron e Puppeteer. Ele fornece uma interface de usuário simples para configurar e executar o bot.

## Funcionalidades

- Automatizar seguir usuários do Instagram
- Automatizar deixar de seguir usuários do Instagram
- Configuração de limites e atrasos para evitar bloqueios
- Interface de usuário amigável
- Armazenamento de configurações localmente

## Tecnologias Utilizadas

- [Electron](https://www.electronjs.org/) - Framework para aplicações desktop com web technologies
- [React](https://reactjs.org/) - Biblioteca JavaScript para construção de interfaces
- [Puppeteer](https://pptr.dev/) - Biblioteca Node para controle do Chrome/Chromium
- [Puppeteer Extra](https://github.com/berstend/puppeteer-extra) - Plugin system para Puppeteer
- [Puppeteer Extra Plugin Stealth](https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-stealth) - Para evitar detecção de bot

## Como Executar

### Pré-requisitos

- Node.js (versão 14 ou superior)
- npm ou yarn

### Passos

1. Clone o repositório:
   ```bash
   git clone <url-do-repositorio>
   cd InstagramAutoBot
   ```

2. Instale as dependências:
   ```bash
   npm install
   ```

3. Inicie o aplicativo:
   ```bash
   npm start
   ```

   Isso iniciará tanto o frontend React quanto o Electron.

   Alternativamente, você pode iniciar apenas o Electron (se o frontend já estiver buildado):
   ```bash
   npm run start:electron-only
   ```

## Build para Produção

Para criar um executável para Windows:

```bash
npm run pack-win
```

O executável será gerado na pasta `dist`.

## Configuração

As configurações do bot podem serem feitas através da interface do aplicativo. Elas são salvas localmente usando `electron-store`.

## Licença

Este projeto está licenciado sob a licença MIT - veja o arquivo [LICENSE](LICENSE) para detalhes.

## Contribuindo

1. Fork o projeto
2. Crie uma branch para sua feature (`git checkout -b feature/AmazingFeature`)
3. Commit suas mudanças (`git commit -m 'Add some AmazingFeature'`)
4. Push para a branch (`git push origin feature/AmazingFeature`)
5. Abra um Pull Request

## Contato

Developer - dev@example.com

Link do Projeto: https://github.com/seu-usuario/InstagramAutoBot