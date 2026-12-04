# aidc-simulator Worker

배포 주소: https://aidc-simulator.sunjinfuture2.workers.dev/

이 폴더는 위 주소에서 돌아가는 Cloudflare Worker의 소스 전체입니다. 2026-12-04에 Cloudflare에 배포되어 있던
버전(version 13)을 그대로 내려받아 정리한 것이며, `wrangler deploy`로 만든 번들이 배포본과 동일함을 확인했습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `worker.mjs` | Worker 코드. 매일 GPU 임대단가를 수집해 D1에 저장하고 `/api/{model}`로 제공 |
| `wrangler.jsonc` | 배포 설정 (Worker 이름, 정적 자산, D1 바인딩, 크론) |
| `public/index.html` | 시뮬레이터 화면. 루트 `/`에서 서빙됨 |
| `public/assets/fonts/PretendardVariable.woff2` | 화면 글꼴 (저장소 루트 `assets/fonts/`와 같은 파일) |
| `schema.sql` | D1 데이터베이스 `aidc-simulator-prices`의 테이블 정의 |
| `package.json` | `npm run deploy` 등 편의 스크립트 |

## 동작

- **정적 화면**: `/api/*`를 제외한 모든 경로는 `public/` 폴더의 파일을 그대로 서빙합니다. `/index.html`은 `/`로 307 리다이렉트됩니다.
- **API**: `GET /api/{h100|h200|a100|b200|b300}?range=latest|30d|all` → `{ from, to, rows: [{ date, price }] }` (price는 USD/GPU·시간).
  화면은 `<meta name="rental-index-api" content="/api/b300">`를 읽어 B300 기초단가를 최신 공시값으로 갱신하고,
  "Rental Price Index" 탭에서 모델별 일별 추이를 보여 줍니다.
- **수집(크론)**: 매일 23:00 UTC(08:00 KST)에 `https://www.silicondata.com/products/silicon-index/{model}` 페이지의
  "Neo-Cloud" 일별 단가 표를 읽어 `rental_prices` 테이블에 upsert 합니다. 2026-11-04 이후 데이터만 보관합니다.

## 배포 방법

```bash
cd worker
npm install          # 처음 한 번 (wrangler 설치)
npx wrangler login   # 또는 CLOUDFLARE_API_TOKEN 환경변수
npm run deploy
```

`wrangler deploy`가 `worker.mjs` 번들과 `public/` 자산을 함께 올리고, 변경된 자산만 업로드합니다.

## 저장소 루트의 HTML 파일과의 관계

- `AIDC_Revenue-Structure_Simulator_3y_rev14.6.html`(루트): GitHub Pages용 단일 파일 버전. Rental Price Index 기능과 API 연동이 없습니다.
- `public/index.html`(이 폴더): 위 파일에 Rental Price Index 탭·모델 사이드바·API 연동을 더하고 CDN 글꼴 링크를 제거한 배포용 버전입니다.
- 시뮬레이터 화면을 고칠 때는 두 파일 중 어느 쪽을 바꿀지 정해야 하며, 실제 서비스 주소에 반영되는 것은 `public/index.html` 입니다.
