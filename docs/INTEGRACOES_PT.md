# Integrações do Retake Gym: Hevy, Strava e relógio

O Retake Gym é o lugar onde você registra tudo. Daqui os treinos vão para os outros apps:

```
Retake Gym ──treino com séries──▶ Hevy ──(integração do próprio Hevy)──▶ Strava
Relógio Garmin ──corrida/caminhada──▶ Strava ──▶ Retake Gym (entra como cardio)
```

- **Hevy**: cada treino finalizado vai para a sua conta do Hevy, com todas as séries, cargas e
  repetições. Se o Hevy estiver ligado ao Strava (no app do Hevy), ele publica no Strava do jeito
  que já faz com os treinos dele.
- **Strava**: as corridas, caminhadas, pedaladas e natação que o relógio manda para o Strava entram
  no histórico do Retake Gym como cardio (tempo, velocidade, distância, frequência cardíaca). Dá
  também para publicar os treinos de academia direto no Strava, mas isso vem **desligado**: com o
  Hevy publicando, cada treino apareceria duas vezes.

Tudo fica em **Configurações → Integrações**, no app e no site.

## Hevy (cada pessoa faz o seu)

1. Precisa do **Hevy Pro**. No Hevy, abra hevy.com/settings?developer e crie uma chave de API.
2. No Retake Gym: Configurações → Integrações → Hevy → **Conectar** e cole a chave.
3. Pronto. Finalize um treino e ele aparece no Hevy em alguns segundos. Na mesma tela você vê o
   último envio, pausa o envio, testa a chave ou desconecta.

Exercícios que o Hevy já tem vão para o exercício dele. Os outros viram um exercício
personalizado no seu Hevy, com o nome em português, criado uma vez só. Treinos que vieram do
Strava (corridas do relógio) nunca são mandados ao Hevy, para não duplicar no Strava.

## Strava (o dono do servidor faz uma vez)

O Strava exige que cada servidor tenha o seu "app" cadastrado:

1. Entre em **strava.com/settings/api** com a sua conta do Strava e crie o app:
   - Nome: Retake Gym. Categoria: Training. Site: https://gym.retaketecnologia.com.br
   - **Authorization Callback Domain**: `gym.retaketecnologia.com.br`
2. Copie o **Client ID** e o **Client Secret** e coloque no `.env` da VPS (`~/retakegym/.env`):
   ```
   INTEGRATIONS=hevy,strava
   STRAVA_CLIENT_ID=123456
   STRAVA_CLIENT_SECRET=abc...
   ```
3. Rode `cd ~/retakegym && sudo bash deploy/install.sh` para reiniciar.

Depois disso, cada pessoa conecta o próprio Strava em Configurações → Integrações → Strava →
**Conectar** (abre a página do Strava para autorizar). As corridas dos últimos 30 dias entram na
hora, e as novas entram sempre que o app abre (no máximo a cada meia hora) ou pelo botão
**Importar agora**.

Um app novo no Strava começa liberado só para o dono (o "athlete capacity" é 1). Para os amigos
também conectarem, peça o aumento no próprio painel do Strava (strava.com/settings/api).

## Garmin Forerunner 55

Hoje o caminho é pelo Strava: o relógio grava a corrida, o Garmin Connect manda para o Strava
(Garmin Connect → Configurações → Apps conectados → Strava) e o Retake Gym puxa do Strava.

O repositório já tem um app de relógio Garmin (docs/GARMIN.md) que roda no Forerunner 55 e deixa
marcar as séries no pulso, mas falta ligar a ponte com o celular (Connect IQ Mobile SDK no app
Android) e publicar na loja Connect IQ. É um passo futuro.
