# aidc-simulator Worker

배포 주소: https://aidc-simulator.sunjinfuture2.workers.dev/

이 폴더는 위 주소에서 돌아가는 Cloudflare Worker의 소스 전체입니다. 2026-12-04에 Cloudflare에 배포되어 있던
버전(version 13)을 그대로 내려받아 정리한 것이며, `wrangler deploy`로 만든 번들이 배포본과 동일함을 확인했습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `worker.mjs` | Worker 코드. 매일 GPU 임대단가를 수집해 D1에 저장하고 `/api/{model}`로 제공 |
| `wrangler.jsonc` | 배포 설정 (Worker 이름, 정적 자산, D1 바인딩, 크론) |
| `index.html` | 시뮬레이터 화면. Worker에 텍스트 모듈로 포함되어 루트 `/`에서 서빙됨 |
| `public/assets/fonts/PretendardVariable.woff2` | 화면 글꼴 (저장소 루트 `assets/fonts/`와 같은 파일) |
| `public/assets/fonts/report/Pretendard-*.ttf` | 보고서 PDF 내보내기용 글꼴. 없으면 PDF 생성이 실패한다 |
| `schema.sql` | D1 데이터베이스 `aidc-simulator-prices`의 테이블 정의 |
| `package.json` | `npm run deploy` 등 편의 스크립트 |

## 동작

- **화면**: `/`는 Worker가 `index.html`을 직접 서빙합니다(ETag/304 지원, 재검증 필수 캐시). `/index.html`은 `/`로 307 리다이렉트됩니다.
  `/api/*`와 `/` 외의 경로는 `public/` 폴더의 정적 자산(폰트)을 서빙합니다.
  화면을 자산이 아닌 코드에 포함한 이유: 자산 업로드는 일회용 JWT 인증을 쓰는데 Claude 작업 환경의 프록시가 그 헤더를
  API 토큰으로 덮어써 자산 갱신이 불가능합니다. 코드에 포함하면 스크립트 업로드만으로 화면이 갱신됩니다.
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

`wrangler deploy`가 `worker.mjs` 번들(화면 HTML 포함)과 `public/` 자산을 함께 올리고, 변경된 자산만 업로드합니다.

## 저장소 루트의 HTML 파일과의 관계

- `AIDC_Revenue-Structure_Simulator_3y_rev14.6.html`(루트): GitHub Pages용 단일 파일 버전. Rental Price Index 기능과 API 연동이 없습니다.
- `worker/index.html`(이 폴더): 위 파일에 Rental Price Index 탭·모델 사이드바·API 연동을 더하고 CDN 글꼴 링크를 제거한 배포용 버전입니다.
- 시뮬레이터 화면을 고칠 때는 두 파일 중 어느 쪽을 바꿀지 정해야 하며, 실제 서비스 주소에 반영되는 것은 `worker/index.html` 입니다.

## 프리셋 공유 저장소

헤더의 프리셋은 D1 `presets` 테이블에 저장되어 어느 기기에서 열어도 같은 목록이 보인다.
Worker의 `/api/presets`(GET 목록, PUT `/api/presets/{id}` 저장, DELETE 삭제)가 이를 처리한다.
로그인 절차가 없으므로 사이트 주소를 아는 사람은 누구나 프리셋을 읽고 고치거나 지울 수 있다.
