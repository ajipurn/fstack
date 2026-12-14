"""One module per wire API, each a `backends.Provider`: OpenAI Chat Completions and
Responses, Anthropic Messages, Bedrock Converse and Gemini. They build the API's request
from fstack's `Turn`s and `ToolDefinition`s, send it whole or streamed through the SDK
client `backends` makes, and read back an `Answer` (text, tool calls, usage, finish
reason, reasoning). SDK errors become `errors.ProviderFailure`s."""
