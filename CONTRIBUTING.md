# Contribuindo

Contribuições são bem-vindas, em PT-BR, sem EM DASH.

Antes de abrir uma contribuição:

- Um assunto por contribuição. Não misture correção de bug com reestruturação.
- Nada de segredo, token ou dado pessoal em código, log ou issue.
- Diga o que muda e como você verificou. "Funciona" não é evidência: anexe saída de comando, print ou teste.
- Mudança no painel testa no host real (OpenCode Desktop) ou explica por que não deu.
- A metade servidor (`index.ts`, `rpc.ts`, `project-archive.ts`, `project-merge.ts`) não ganha dependência nova sem justificativa.
- Escrita no banco real só mediante ação do usuário. Teste em cópia do banco.

## Modelo por tipo de contribuição

### Relato de bug

```markdown
**O que aconteceu**
<uma frase>

**O que era esperado**
<uma frase>

**Como reproduzir**
1. ...
2. ...

**Evidência**
<print, log, saída de comando>

**Ambiente**
- OpenCode Desktop: <versão>
- Sistema: <distro/versão>
- Plugin: <versão do plugin.toml>
```

### Pedido de recurso

```markdown
**Dor**
<o problema real, com quem sofre e quando>

**Proposta**
<o que deveria existir>

**Alternativas**
<o que você tentou ou descartou>

**Impacto no banco**
<lê, escreve, ou não toca: qual operação>
```

### Correção de código

```markdown
**O que quebrava**
<causa raiz, não só o sintoma>

**O que muda**
<arquivos e comportamento>

**Verificação**
<comando, teste e saída>

**Risco**
<o que pode quebrar em outro cenário>
```

### Documentação

```markdown
**Trecho**
<arquivo e seção>

**Problema**
<o que está errado ou ambíguo>

**Texto proposto**
<o novo texto ou o diff>
```

### Ajuste de interface

```markdown
**Tela e contexto**
<onde, em que estado>

**Antes / depois**
<prints lado a lado>

**Acessibilidade**
<teclado, foco, movimento reduzido>

**Larguras testadas**
<ex.: 720px, 1120px>
```

## Revisão

Toda contribuição passa por revisão de alguém diferente do autor. Os critérios bloqueantes são: segurança, perda ou vazamento de dado, número errado e teste obrigatório falhando por defeito do código.
