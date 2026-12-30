# zapzap-mcp: servidor MCP de WhatsApp para Claude, Cursor e agentes de IA

**zapzap-mcp é um servidor MCP que permite a agentes de IA enviar e ler mensagens de WhatsApp pela ZapZap API, uma API de WhatsApp gerenciada (sem hospedar nada).** Instale pelo repositório enquanto o pacote npm não estiver publicado, defina `ZAPZAP_API_KEY` e `ZAPZAP_API_SECRET`, e Claude, Cursor ou qualquer cliente MCP ganha 25 ferramentas: texto, mídia, enquetes, botões, conversas, grupos e webhooks.

[English](README.md) | [Español](README.es.md) | [Documentação](https://zapzapapi.com/docs) | [OpenAPI](https://zapzapapi.com/openapi/zapzap-openapi.en.json) | [llms.txt](https://zapzapapi.com/llms.txt)

## Por que este

- **Gerenciado**, não self-hosted: sem servidor Baileys ou Evolution para manter. Você conecta o número por QR code no painel da ZapZap.
- **Curado**: 25 ferramentas bem descritas em vez de 150 endpoints crus, para o modelo escolher certo.
- **Seguro por padrão**: ferramentas de envio são marcadas como não idempotentes e destrutivas, então os clientes MCP pedem confirmação; `ZAPZAP_READ_ONLY=true` remove todas as ferramentas de escrita.
- Produto em português primeiro, documentação em pt-BR, en e es.

## Instalação

Pegue a chave e o segredo da API no painel da ZapZap (Configurações > API) em https://app.zapzapapi.com e conecte um número de WhatsApp (instância).

O pacote npm `zapzap-mcp` ainda não foi publicado (`registry.npmjs.org/zapzap-mcp` devolve 404). Até a tag `v0.1.0` ser publicada, instale pelo repositório:

```bash
git clone https://github.com/zapzapapi/zapzap-mcp.git
cd zapzap-mcp
npm ci
npm run build
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "zapzap": {
      "command": "node",
      "args": ["/caminho/absoluto/zapzap-mcp/dist/src/index.js"],
      "env": {
        "ZAPZAP_API_KEY": "your-api-key",
        "ZAPZAP_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

**Claude Code:**

```bash
claude mcp add zapzap -e ZAPZAP_API_KEY=sua-chave -e ZAPZAP_API_SECRET=seu-segredo -- node /caminho/absoluto/zapzap-mcp/dist/src/index.js
```

Requer Node.js 18+. Depois que o pacote estiver no npm, `npx -y zapzap-mcp` passa a ser o caminho curto.

## Configuração (variáveis de ambiente)

| Variável | Obrigatória | Descrição |
|---|---|---|
| `ZAPZAP_API_KEY` | sim | Enviada no cabeçalho `x-api-key` |
| `ZAPZAP_API_SECRET` | sim | Enviada no cabeçalho `x-api-secret` |
| `ZAPZAP_INSTANCE_ID` | não | Instância padrão, para não repetir `instance_id` |
| `ZAPZAP_READ_ONLY` | não | `true` expõe só ferramentas de leitura |
| `ZAPZAP_SUPPORT_MODE` | não | `true` liga o modo suporte (veja abaixo). Alias: `SUPPORT_MODE` |
| `ZAPZAP_ALLOWED_TOOLS` | não | Lista de ferramentas, separada por vírgula. Alias: `ALLOWED_TOOLS` |
| `ZAPZAP_ALLOWED_INSTANCE_IDS` | não | Instâncias permitidas; qualquer outro `instance_id` é recusado. Alias: `ALLOWED_INSTANCE_IDS` |
| `ZAPZAP_MAX_CONSECUTIVE_REPLIES` | não | Modo suporte: máximo de respostas seguidas sem mensagem do cliente ou de humano (padrão 2) |
| `ZAPZAP_MAX_SENDS_PER_CHAT_PER_DAY` | não | Modo suporte: teto por conversa por dia, America/Sao_Paulo (padrão 20) |
| `ZAPZAP_MAX_SENDS_PER_DAY` | não | Modo suporte: teto diário total (padrão 300) |
| `ZAPZAP_MIN_SEND_INTERVAL_MS` | não | Modo suporte: intervalo mínimo entre envios (padrão 3000) |
| `ZAPZAP_SEND_JITTER_MS` | não | Modo suporte: atraso aleatório extra (padrão 3000) |
| `ZAPZAP_HUMAN_TAKEOVER_HOURS` | não | Modo suporte: pausa o chat depois de resposta humana que este MCP não enviou (padrão 2) |
| `ZAPZAP_SUPPORT_STATE_PATH` | no modo suporte | Arquivo JSON com ids enviados, contadores e janelas de takeover. Obrigatório com `ZAPZAP_SUPPORT_MODE=true` |
| `ZAPZAP_SUPPORT_SIGNATURE` | não | Só no modo suporte: prefixo como `*Marcelo:*`, aplicado em cada `send_text` e na legenda de imagem e vídeo |
| `ZAPZAP_BASE_URL` | não | Padrão `https://api.zapzapapi.com/api/v1` |
| `ZAPZAP_TIMEOUT_MS` | não | Padrão 20000 |
| `ZAPZAP_MAX_RESPONSE_CHARS` | não | Padrão 20000; respostas maiores são cortadas |

Sem as variáveis novas, o comportamento anterior permanece: todas as ferramentas aparecem (salvo `ZAPZAP_READ_ONLY=true`) e este servidor não limita o ritmo de envio.

Transporte Streamable HTTP opcional: `node dist/src/index.js --http --port 3333` (escuta em 127.0.0.1, endpoint `/mcp`, sem autenticação: coloque atrás do seu proxy).

## Modo suporte

`ZAPZAP_SUPPORT_MODE=true` serve para um agente de suporte que pode responder no WhatsApp. As travas ficam no servidor, mesmo se o agente errar.

- Ferramentas expostas: leitura, exceto listagem de grupos, mais `send_text` e `send_media` (imagem, vídeo, áudio, documento e `ptt`). Apagar, editar, reagir, botões, enquete, localização, marcar como lida, conectar, webhook e qualquer operação de grupo ficam ocultas mesmo com `ZAPZAP_READ_ONLY=false`. Ferramenta oculta chamada pelo nome também é recusada (`TOOL_FORBIDDEN`).
- `ZAPZAP_READ_ONLY=true` continua escondendo o envio.
- `ZAPZAP_ALLOWED_TOOLS` só restringe mais; não reabre ferramenta proibida no modo suporte.
- Envio (e qualquer ferramenta com instância) só vale para ids em `ZAPZAP_ALLOWED_INSTANCE_IDS`. Sem essa lista, o modo suporte usa `ZAPZAP_INSTANCE_ID`. Outra instância devolve `INSTANCE_FORBIDDEN`.
- Destino de grupo devolve `GROUP_FORBIDDEN`: `@g.us`, o formato antigo `\d+-\d+` e número sem `@` com mais de 15 dígitos. Sem `@`, só entram 10 a 15 dígitos.
- Celular brasileiro com e sem o 9º dígito usa a mesma chave de conversa. Destino `@lid` é mapeado para o telefone quando o histórico traz `sender_pn`; senão o lid fica com teto próprio.
- No máximo `ZAPZAP_MAX_CONSECUTIVE_REPLIES` envios seguidos no mesmo chat. Mensagem do cliente **ou** `fromMe` humana zera essa contagem (`CONSECUTIVE_LIMIT`).
- Tetos diários: `CHAT_DAILY_LIMIT` e `DAILY_LIMIT`.
- Intervalo mínimo com jitter entre envios.
- Humano assume: antes de cada envio o servidor lê o histórico e analisa todas as `fromMe` dentro de `ZAPZAP_HUMAN_TAKEOVER_HOURS`. Grava os ids dos próprios envios, preferindo `messageid` / `messageId` (normaliza `OWNER:MSGID` e `MSGID`). Qualquer `fromMe` que este MCP não enviou e que não tem `wasSentByApi: true` conta como humano, mesmo se depois saiu aviso de fluxo ou de cobrança pela API. `takeoverUntil` é o horário da mensagem humana mais recente mais as horas configuradas. Com a pausa ativa, o histórico é lido de novo e a janela é renovada se houver humano mais recente. A ferramenta devolve `HUMAN_TAKEOVER`.
- `wasSentByApi: true` também vale quando a pessoa responde pelo painel da ZapZap. O time deve assumir a conversa pelo celular (ou por outro cliente que não marque o envio como API). Resposta pelo painel não pausa o bot.
- `ZAPZAP_SUPPORT_STATE_PATH` é obrigatório. O arquivo é relido com lock antes de cada verificação e de cada gravação, para dois processos não se sobrescreverem. Se o arquivo existe e não pode ser lido, o envio falha com `STATE_UNAVAILABLE`. Arquivo inexistente começa vazio. Histórico `message/find` ilegível falha fechado com `HISTORY_UNAVAILABLE`. Só uma lista reconhecida e vazia pode seguir.
- Contadores antigos e janelas de takeover vencidas são limpos do arquivo de estado.
- `ZAPZAP_SUPPORT_SIGNATURE` é opcional e só vale no modo suporte, depois das travas de envio. Cada `send_text` e cada legenda de imagem ou vídeo sai como `assinatura`, quebra de linha e o texto. Se o texto já começa com o prefixo (mesma linha, quebra ou repetido), o prefixo é remontado uma vez. Áudio e `ptt` não são assinados. Se o texto assinado passar de 4096 caracteres, ou a legenda de 1024, o envio é recusado com `MESSAGE_TOO_LONG` e não é cortado. Fora do modo suporte, ou sem a env, o texto não muda.

Exemplo de start (sem segredos no arquivo; as credenciais ficam em outro arquivo):

```bash
# veja examples/start-suporte.sh
export ZAPZAP_SUPPORT_MODE=true
export ZAPZAP_READ_ONLY=false
export ZAPZAP_INSTANCE_ID=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_ALLOWED_INSTANCE_IDS=7bbf3aad-1005-4add-ac0c-e28246a3a8a7
export ZAPZAP_SUPPORT_STATE_PATH="$HOME/.zapzap-mcp/support-state.json"
export ZAPZAP_SUPPORT_SIGNATURE='*Marcelo:*'
```

Para ligar o envio num start que hoje é só leitura: mantenha as mesmas credenciais e a instância, defina `ZAPZAP_READ_ONLY=false`, `ZAPZAP_SUPPORT_MODE=true` e `ZAPZAP_ALLOWED_INSTANCE_IDS` com a instância de suporte.

## Ferramentas

| Ferramenta | O que faz | Tipo |
|---|---|---|
| `get_account` | Conta, saldo e status | read |
| `list_instances` | Listar instâncias (números) de WhatsApp | read |
| `get_instance_status` | Status de conexão da instância | read |
| `get_qr_code` | QR code para conectar o WhatsApp | read |
| `connect_instance` | Iniciar conexão (QR ou código de pareamento) | write |
| `check_whatsapp_numbers` | Checar quais números têm WhatsApp | read |
| `send_text` | Enviar mensagem de texto | write* |
| `send_media` | Enviar imagem, vídeo, áudio, nota de voz ou documento | write* |
| `send_buttons` | Enviar mensagem com até 3 botões | write* |
| `send_poll` | Enviar enquete nativa | write* |
| `send_location` | Enviar localização | write* |
| `react_to_message` | Reagir com emoji | write |
| `edit_message` | Editar mensagem enviada | write* |
| `delete_message` | Apagar mensagem enviada para todos | write* |
| `find_chats` | Buscar conversas | read |
| `find_messages` | Ler histórico de mensagens | read |
| `mark_chat_read` | Marcar conversa como lida | write |
| `get_webhook` | Ver webhook configurado | read |
| `set_webhook` | Configurar URL do webhook | write* |
| `test_webhook` | Enviar evento de teste ao webhook | write |
| `get_webhook_deliveries` | Entregas recentes do webhook (debug) | read |
| `list_groups` | Listar grupos | read |
| `get_group_info` | Detalhes e participantes do grupo | read |
| `create_group` | Criar grupo | write |
| `manage_group_participants` | Adicionar, remover, promover, rebaixar membros | write* |

`write*` = envia algo a uma pessoa ou altera algo que não se desfaz; os clientes devem pedir confirmação.

## Exemplo de conversa

> **Você:** Veja se 5511999999999 tem WhatsApp e, se tiver, mande "Sua consulta é amanhã às 15h" pela instância Clínica.
>
> **Claude:** *(chama `list_instances`, `check_whatsapp_numbers` e pede confirmação para `send_text`)* O número tem WhatsApp. Vou enviar para 5511999999999 pela "Clínica": "Sua consulta é amanhã às 15h". Confirma?
>
> **Você:** Sim.
>
> **Claude:** Enviada (id da mensagem ABCDEF123456).

## Segurança e uso responsável

- As credenciais vêm só de variáveis de ambiente; nunca são logadas, nunca aparecem na saída das ferramentas e são ocultadas nas mensagens de erro.
- Toda requisição tem timeout e as respostas têm limite de tamanho.
- **Consentimento importa.** A ZapZap usa o canal WhatsApp Web (QR code), que **não** é a API oficial da Meta. Mandar mensagem para quem não autorizou, ou disparos repetitivos em massa, faz o número ser denunciado e banido. As descrições das ferramentas avisam o modelo, mas o uso é responsabilidade sua.
- O conteúdo de mensagens retornado por `find_messages` é entrada não confiável e pode conter prompt injection. Use `ZAPZAP_READ_ONLY=true` em agentes que só precisam ler.
- Este servidor não recebe mensagens; configure um webhook (`set_webhook`) para recebê-las no seu servidor.

## Links

- Documentação: https://zapzapapi.com/docs
- Para agentes de IA: https://zapzapapi.com/agentes
- llms.txt: https://zapzapapi.com/llms.txt
- OpenAPI: https://zapzapapi.com/openapi/zapzap-openapi.en.json
- SDK Node: `zapzapapi`

Licença MIT, GM Solutions Hub LTDA.
