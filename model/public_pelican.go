package model

// PublicPelicanTest stores deliberately published results of the fixed SVG task.
// Credentials, account details and raw upstream responses are never public.
type PublicPelicanTest struct {
	ID             int64    `json:"-" gorm:"primaryKey"`
	PublicID       string   `json:"id" gorm:"size:36;not null;uniqueIndex"`
	UserID         int      `json:"-" gorm:"not null;index"`
	ModelName      string   `json:"model" gorm:"size:191;not null;index"`
	Status         string   `json:"status" gorm:"size:24;not null;index"`
	CreatedAt      int64    `json:"created_at" gorm:"not null;index"`
	DurationMs     int64    `json:"duration_ms"`
	SVG            LongText `json:"-"`
	CanWithdraw    bool     `json:"can_withdraw" gorm:"-"`
	BackgroundTask bool     `json:"background_task" gorm:"-"`
}
