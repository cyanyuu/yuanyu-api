package model

import (
	"os"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestSumUsedQuotaSubtractsRefundsDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case "sqlite":
				driver = sqlite.Open(":memory:")
			case "mysql":
				dsn := os.Getenv("TEST_MYSQL_DSN")
				if dsn == "" {
					t.Skip("TEST_MYSQL_DSN not configured")
				}
				driver = mysql.Open(dsn)
			case "postgres":
				dsn := os.Getenv("TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("TEST_POSTGRES_DSN not configured")
				}
				driver = postgres.Open(dsn)
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(1)
			require.False(t, db.Migrator().HasTable(&Log{}), "use an empty dedicated test database")
			previousDB, previousType := LOG_DB, common.LogDatabaseType()
			LOG_DB = db
			common.SetLogDatabaseType(common.DatabaseType(dialect))
			initCol()
			t.Cleanup(func() {
				assert.NoError(t, db.Migrator().DropTable(&Log{}))
				LOG_DB = previousDB
				common.SetLogDatabaseType(previousType)
				initCol()
				assert.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.Migrator().CreateTable(&Log{}))
			versionQuery := "SELECT version()"
			if dialect == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)
			now := time.Now().Unix()
			logs := []Log{
				{Type: LogTypeConsume, Quota: 3237500, CreatedAt: now, Username: "alice", ModelName: "video", TokenName: "video-token", ChannelId: 12, Group: "video", PromptTokens: 10, CompletionTokens: 20},
				{Type: LogTypeRefund, Quota: 1827250, CreatedAt: now, Username: "alice", ModelName: "video", TokenName: "video-token", ChannelId: 12, Group: "video", PromptTokens: 100, CompletionTokens: 200},
				{Type: LogTypeConsume, Quota: 500, CreatedAt: now - 120, Username: "bob", ModelName: "chat", TokenName: "chat-token", ChannelId: 13, Group: "chat"},
				{Type: LogTypeRefund, Quota: 300, CreatedAt: now - 120, Username: "bob", ModelName: "chat", TokenName: "chat-token", ChannelId: 13, Group: "chat"},
				{Type: LogTypeTopup, Quota: 9999999, CreatedAt: now},
			}
			require.NoError(t, db.Create(&logs).Error)
			for _, tc := range []struct {
				name, model, username, token, group string
				channel, quota, rpm, tpm            int
				start, end                          int64
			}{
				{name: "all users net usage", quota: 1410450, rpm: 1, tpm: 30},
				{name: "user isolation", username: "alice", quota: 1410250, rpm: 1, tpm: 30},
				{name: "model filter", model: "video", quota: 1410250, rpm: 1, tpm: 30},
				{name: "token filter", token: "video-token", quota: 1410250, rpm: 1, tpm: 30},
				{name: "channel filter", channel: 12, quota: 1410250, rpm: 1, tpm: 30},
				{name: "group filter", group: "video", quota: 1410250, rpm: 1, tpm: 30},
				{name: "date range", start: now - 120, end: now - 120, quota: 200, rpm: 1, tpm: 30},
				{name: "empty selection", username: "nobody"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					stat, err := SumUsedQuota(0, tc.start, tc.end, tc.model, tc.username, tc.token, tc.channel, tc.group)
					require.NoError(t, err)
					assert.Equal(t, Stat{Quota: tc.quota, Rpm: tc.rpm, Tpm: tc.tpm}, stat)
				})
			}
		})
	}
}
