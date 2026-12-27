# Changelog

Todas as mudanças notáveis deste projeto são documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.11.0/) e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [0.2.0] - 2026-12-27

### Added
- Painel de manutenção de projetos no OpenCode Desktop com GUI Psychoscript e RPC de servidor.
- Backup lógico de fusões, diário v2 com sha256, retenção de 20 entradas e 50 MB, e fila de fusão em segundo plano.

### Fixed
- Preserva o ícone do projeto de origem no destino ao mesclar projetos sem ícone.
- Corrige a retenção do backup de fusão para parar na primeira entrada que não cabe.
- Corrige campos opcionais undefined em jobs de fusão e atualiza a lista de fusões ao abrir ou atualizar a fila.
- Atualiza o campo de novo grupo com a versão do editor e usa chaves únicas nos switches do cabeçalho.
