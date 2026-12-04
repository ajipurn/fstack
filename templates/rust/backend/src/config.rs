//! Settings from `backend/.env` (and the process environment, which wins).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    Development,
    Test,
    Production,
}

impl Environment {
    /// As `APP_ENVIRONMENT` spells it; `/api/health` reports it to the dashboard.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Development => "development",
            Self::Test => "test",
            Self::Production => "production",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub environment: Environment,
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub access_key: String,
    pub allowed_origins: Vec<String>,
    pub agent_workers: usize,
    pub llm: LlmConfig,
}

#[derive(Debug, Clone, Default)]
pub struct LlmConfig {
    /// None until APP_LLM_MODEL is set: runs then fail at their first step.
    pub model: Option<String>,
    pub api_key: Option<String>,
    /// An OpenAI-compatible endpoint for every model, instead of the provider genai picks.
    pub base_url: Option<String>,
    pub rates: Rates,
}

/// USD per million tokens. A call is unpriced unless both input and output rates are set.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Rates {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
}

#[derive(Debug, thiserror::Error)]
#[error("invalid backend settings: {}", .0.join("; "))]
pub struct ConfigError(pub Vec<String>);

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_vars(|name| std::env::var(name).ok())
    }

    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let get = |name: &str| {
            var(name)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let mut problems = Vec::new();

        let environment = match get("APP_ENVIRONMENT").as_deref() {
            None | Some("development") => Environment::Development,
            Some("test") => Environment::Test,
            Some("production") => Environment::Production,
            Some(other) => {
                problems.push(format!(
                    "APP_ENVIRONMENT must be development, test or production, not {other:?}"
                ));
                Environment::Development
            }
        };

        let access_key = get("APP_ACCESS_KEY").unwrap_or_default();
        if access_key.len() < 32 {
            problems.push("APP_ACCESS_KEY must be at least 32 characters (fstack new writes one)".into());
        }

        let database_url = get("APP_DATABASE_URL").unwrap_or_default();
        if !database_url.starts_with("mysql://") {
            problems.push("APP_DATABASE_URL must be a mysql:// URL".into());
        }

        let port = match get("APP_PORT").map(|port| port.parse::<u16>()) {
            None => 8710,
            Some(Ok(port)) if port > 0 => port,
            Some(_) => {
                problems.push("APP_PORT must be a port number".into());
                8710
            }
        };

        let agent_workers = match get("APP_AGENT_WORKERS").map(|n| n.parse::<usize>()) {
            None => 2,
            Some(Ok(n)) if (1..=64).contains(&n) => n,
            Some(_) => {
                problems.push("APP_AGENT_WORKERS must be a number from 1 to 64".into());
                2
            }
        };

        let base_url = get("APP_LLM_BASE_URL").map(|url| url.trim_end_matches('/').to_owned());
        if let Some(url) = &base_url
            && (!(url.starts_with("http://") || url.starts_with("https://")) || url.contains('@') || url.contains('?'))
        {
            problems.push("APP_LLM_BASE_URL must be an http(s) URL without credentials or a query".into());
        }

        let mut rate = |name: &str| match get(name).map(|value| value.parse::<f64>()) {
            None => None,
            Some(Ok(value)) if (0.0..=100_000.0).contains(&value) => Some(value),
            Some(_) => {
                problems.push(format!("{name} must be a number of USD per million tokens"));
                None
            }
        };
        let rates = Rates {
            input: rate("APP_LLM_INPUT_RATE"),
            output: rate("APP_LLM_OUTPUT_RATE"),
            cache_read: rate("APP_LLM_CACHE_READ_RATE"),
        };

        if !problems.is_empty() {
            return Err(ConfigError(problems));
        }

        Ok(Config {
            environment,
            host: get("APP_HOST").unwrap_or_else(|| "127.0.0.1".into()),
            port,
            database_url,
            access_key,
            allowed_origins: get("APP_ALLOWED_ORIGINS")
                .unwrap_or_else(|| "http://127.0.0.1:5710,http://localhost:5710".into())
                .split(',')
                .map(|origin| origin.trim().to_owned())
                .filter(|origin| !origin.is_empty())
                .collect(),
            agent_workers,
            llm: LlmConfig {
                model: get("APP_LLM_MODEL"),
                api_key: get("APP_LLM_API_KEY"),
                base_url,
                rates,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let base = [
            ("APP_ACCESS_KEY", "k".repeat(40)),
            ("APP_DATABASE_URL", "mysql://root:root@127.0.0.1:3306/app".into()),
        ];
        Config::from_vars(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
                .or_else(|| {
                    base.iter()
                        .find(|(key, _)| *key == name)
                        .map(|(_, value)| value.clone())
                })
        })
    }

    #[test]
    fn defaults_fill_what_is_unset() {
        let config = config(&[]).unwrap();
        assert_eq!(config.port, 8710);
        assert_eq!(config.agent_workers, 2);
        assert_eq!(config.llm.model, None);
        assert_eq!(
            config.allowed_origins,
            ["http://127.0.0.1:5710", "http://localhost:5710"]
        );
    }

    #[test]
    fn empty_values_count_as_unset() {
        let config = config(&[("APP_LLM_MODEL", " "), ("APP_LLM_INPUT_RATE", "")]).unwrap();
        assert_eq!(config.llm.model, None);
        assert_eq!(config.llm.rates.input, None);
    }

    #[test]
    fn every_problem_is_reported_at_once() {
        let error = config(&[
            ("APP_ACCESS_KEY", "short"),
            ("APP_PORT", "x"),
            ("APP_LLM_INPUT_RATE", "-1"),
        ])
        .unwrap_err();
        assert_eq!(error.0.len(), 3, "{error}");
    }

    #[test]
    fn base_url_loses_its_trailing_slash() {
        let config = config(&[("APP_LLM_BASE_URL", "http://127.0.0.1:11434/v1/")]).unwrap();
        assert_eq!(config.llm.base_url.as_deref(), Some("http://127.0.0.1:11434/v1"));
    }
}
