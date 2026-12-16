use iced::widget::{button, container, text_input};
use iced::{Background, Border, Color, Shadow, Theme, Vector};

// Editorial Cinema Monochrome — crisp, quiet, native studio aesthetics (Zero AI slop)
pub const BG_CANVAS: Color = Color::from_rgb(0.051, 0.055, 0.067); // #0D0E11
pub const BG_PANEL: Color = Color::from_rgb(0.082, 0.086, 0.106); // #15161B
pub const BG_CARD: Color = Color::from_rgb(0.106, 0.114, 0.137); // #1B1D23
pub const BG_HOVER: Color = Color::from_rgb(0.145, 0.153, 0.188); // #252730
pub const BG_INPUT: Color = Color::from_rgb(0.114, 0.122, 0.149); // #1D1F26 (distinct elevated charcoal)
pub const BG_INPUT_FOCUSED: Color = Color::from_rgb(0.141, 0.153, 0.188); // #242730 (brightens on focus)
pub const BORDER_SUBTLE: Color = Color::from_rgba(1.0, 1.0, 1.0, 0.11);
pub const BORDER_STRONG: Color = Color::from_rgba(1.0, 1.0, 1.0, 0.20);
pub const TEXT_PRIMARY: Color = Color::from_rgb(0.961, 0.965, 0.973); // #F5F6F8
pub const TEXT_SECONDARY: Color = Color::from_rgb(0.686, 0.706, 0.753); // #AFB4C0
pub const TEXT_MUTED: Color = Color::from_rgb(0.545, 0.569, 0.624); // #8B919F
pub const ACCENT_GOLD: Color = Color::from_rgb(0.957, 0.957, 0.965); // Crisp Alabaster Primary CTA
pub const ACCENT_GOLD_HOVER: Color = Color::from_rgb(1.0, 1.0, 1.0);
pub const ACCENT_INK: Color = Color::from_rgb(0.043, 0.047, 0.055);
pub const OK_EMERALD: Color = Color::from_rgb(0.188, 0.643, 0.424); // #30A46C
pub const WARN_AMBER: Color = Color::from_rgb(0.898, 0.627, 0.051);
pub const DANGER_CORAL: Color = Color::from_rgb(0.898, 0.282, 0.302); // #E5484D

pub fn kinosync_theme() -> Theme {
    Theme::custom(
        "KinoSync Studio".to_string(),
        iced::theme::Palette {
            background: BG_CANVAS,
            text: TEXT_PRIMARY,
            primary: ACCENT_GOLD,
            success: OK_EMERALD,
            danger: DANGER_CORAL,
        },
    )
}

pub fn canvas_box(_t: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(BG_CANVAS)),
        text_color: Some(TEXT_PRIMARY),
        ..Default::default()
    }
}

pub fn panel_box(_t: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(BG_PANEL)),
        border: Border {
            color: BORDER_SUBTLE,
            width: 1.0,
            radius: 12.0.into(),
        },
        shadow: Shadow {
            color: Color::from_rgba(0.0, 0.0, 0.0, 0.28),
            offset: Vector::new(0.0, 4.0),
            blur_radius: 14.0,
        },
        ..Default::default()
    }
}

pub fn card_box(_t: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(BG_CARD)),
        border: Border {
            color: BORDER_SUBTLE,
            width: 1.0,
            radius: 10.0.into(),
        },
        ..Default::default()
    }
}

pub fn accent_banner_box(_t: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(Color::from_rgba(1.0, 1.0, 1.0, 0.06))),
        border: Border {
            color: BORDER_STRONG,
            width: 1.0,
            radius: 10.0.into(),
        },
        ..Default::default()
    }
}

pub fn status_pill(color: Color) -> impl Fn(&Theme) -> container::Style {
    move |_t: &Theme| container::Style {
        background: Some(Background::Color(Color::from_rgba(
            color.r, color.g, color.b, 0.14,
        ))),
        border: Border {
            color: Color::TRANSPARENT,
            width: 0.0,
            radius: 99.0.into(),
        },
        text_color: Some(color),
        ..Default::default()
    }
}

pub fn primary_btn(_t: &Theme, status: button::Status) -> button::Style {
    let bg = match status {
        button::Status::Hovered => ACCENT_GOLD_HOVER,
        button::Status::Disabled => Color::from_rgba(0.957, 0.957, 0.965, 0.35),
        _ => ACCENT_GOLD,
    };
    button::Style {
        background: Some(Background::Color(bg)),
        text_color: ACCENT_INK,
        border: Border {
            color: bg,
            width: 1.0,
            radius: 8.0.into(),
        },
        ..Default::default()
    }
}

pub fn secondary_btn(_t: &Theme, status: button::Status) -> button::Style {
    let bg = match status {
        button::Status::Hovered => BG_HOVER,
        _ => BG_CARD,
    };
    button::Style {
        background: Some(Background::Color(bg)),
        text_color: TEXT_PRIMARY,
        border: Border {
            color: BORDER_SUBTLE,
            width: 1.0,
            radius: 8.0.into(),
        },
        ..Default::default()
    }
}

pub fn tab_btn(active: bool) -> impl Fn(&Theme, button::Status) -> button::Style {
    move |_t: &Theme, status: button::Status| {
        if active {
            button::Style {
                background: Some(Background::Color(Color::from_rgba(1.0, 1.0, 1.0, 0.11))),
                text_color: TEXT_PRIMARY,
                border: Border {
                    color: Color::TRANSPARENT,
                    width: 0.0,
                    radius: 8.0.into(),
                },
                ..Default::default()
            }
        } else {
            let bg = match status {
                button::Status::Hovered => Color::from_rgba(1.0, 1.0, 1.0, 0.05),
                _ => Color::TRANSPARENT,
            };
            button::Style {
                background: Some(Background::Color(bg)),
                text_color: TEXT_SECONDARY,
                border: Border {
                    color: Color::TRANSPARENT,
                    width: 0.0,
                    radius: 8.0.into(),
                },
                ..Default::default()
            }
        }
    }
}

pub fn danger_btn(_t: &Theme, status: button::Status) -> button::Style {
    let alpha = match status {
        button::Status::Hovered => 0.24,
        _ => 0.13,
    };
    button::Style {
        background: Some(Background::Color(Color::from_rgba(0.898, 0.282, 0.302, alpha))),
        text_color: Color::from_rgb(1.0, 0.502, 0.522),
        border: Border {
            color: Color::TRANSPARENT,
            width: 0.0,
            radius: 8.0.into(),
        },
        ..Default::default()
    }
}

pub fn dark_input(_t: &Theme, status: text_input::Status) -> text_input::Style {
    let (bg, border) = match status {
        text_input::Status::Focused => (BG_INPUT_FOCUSED, Color::from_rgba(1.0, 1.0, 1.0, 0.46)),
        text_input::Status::Hovered => (BG_INPUT_FOCUSED, Color::from_rgba(1.0, 1.0, 1.0, 0.28)),
        text_input::Status::Disabled => (BG_PANEL, BORDER_SUBTLE),
        text_input::Status::Active => (BG_INPUT, Color::from_rgba(1.0, 1.0, 1.0, 0.18)),
    };
    text_input::Style {
        background: Background::Color(bg),
        border: Border {
            color: border,
            width: 1.0,
            radius: 8.0.into(),
        },
        icon: TEXT_SECONDARY,
        placeholder: TEXT_MUTED,
        value: TEXT_PRIMARY,
        selection: Color::from_rgba(0.95, 0.96, 0.98, 0.28),
    }
}
