# Kotest Integrations (MockK, KMP, Spring, Testcontainers)

> Reference for the `testing/kotest` skill — loaded on demand from SKILL.md.

## Mocking — MockK Integration

Kotest doesn't bundle a mocking library — use **MockK** (the Kotlin-native mock library):

```kotlin
testImplementation("io.mockk:mockk:1.13.13")
```

```kotlin
class WalletServiceTest : StringSpec({
    "fetches from cache when available" {
        val cache = mockk<Cache> {
            every { get(1L) } returns Wallet(1, "cached")
        }
        val api = mockk<Api> {
            coEvery { getWallet(any()) } returns Wallet(1, "remote")
        }

        val service = WalletService(cache, api)
        val result = service.getWallet(1L)

        result.name shouldBe "cached"
        verify(exactly = 0) { runBlocking { api.getWallet(any()) } }
    }
})
```

## KMP Specifics

Kotest works in `commonTest`:

```kotlin
// commonTest/kotlin/WalletTest.kt
class WalletTest : StringSpec({
    "valid mnemonic" {
        Wallet.fromMnemonic("abandon ...").address(0) shouldStartWith "bc1q"
    }
})
```

Per-target test code goes in `androidUnitTest`, `iosTest`, `desktopTest`.

```bash
./gradlew :shared:jvmTest
./gradlew :shared:iosSimulatorArm64Test
./gradlew :shared:desktopTest
```

## Spring Integration (kotest-extensions-spring)

For Spring Boot tests:

```kotlin
testImplementation("io.kotest.extensions:kotest-extensions-spring:1.3.0")
```

```kotlin
@SpringBootTest
class UserServiceTest(private val service: UserService) : StringSpec() {
    override fun extensions() = listOf(SpringExtension)

    init {
        "fetches user" {
            service.findById(1)?.name shouldBe "Alice"
        }
    }
}
```

## Test Containers + Kotest

```kotlin
testImplementation("io.kotest.extensions:kotest-extensions-testcontainers:2.0.2")
```

```kotlin
class IntegrationTest : StringSpec({
    val postgres = install(JdbcDatabaseContainerExtension(PostgreSQLContainer("postgres:16")))

    "queries database" {
        val conn = postgres.createConnection("")
        val rs = conn.createStatement().executeQuery("SELECT 1")
        rs.next() shouldBe true
        rs.getInt(1) shouldBe 1
    }
})
```
