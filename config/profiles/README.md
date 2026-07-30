# Профили соответствия конфигураций 1С

Сюда кладутся профили, полученные обследованием реальной базы Заказчика:

```bash
npm run probe -- --url http://1c.example.ru/base/odata/standard.odata \
                 --user portal --password *** \
                 --write-profile ./config/profiles/customer.json

ONEC_ADAPTER=odata ONEC_PROFILE_FILE=./config/profiles/customer.json npm start
```

Файлы `*.json` в этом каталоге не попадают в репозиторий: они описывают контур
конкретного Заказчика и могут содержать имена внутренних объектов.

Встроенные профили типовых конфигураций (УТ 11, ERP 2, БП 3.0, УНФ) —
в `server/src/integration/onec/profiles.ts`. Они служат стартовой гипотезой и
обязательно проверяются обследованием на реальной базе.
