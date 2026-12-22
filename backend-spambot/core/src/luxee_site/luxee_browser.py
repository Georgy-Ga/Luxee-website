import random
import re
import time

from RPA.Browser.Selenium import Selenium
from SeleniumLibrary.errors import SeleniumLibraryException, NoOpenBrowser
from bs4 import BeautifulSoup
from requests import HTTPError, ReadTimeout
from requests.exceptions import ConnectionError as RequestConnectionError
from selenium.common import WebDriverException, InvalidSessionIdException, StaleElementReferenceException
from selenium.webdriver import ActionChains, Keys
from urllib3.exceptions import ProtocolError

from config import CONFIG
from src.exceptions import UserBlockedError, CompleteDestributionError, LuxeeLoginError, StopDestributionError
from src.logger import logger
from src.luxee_site.luxee_requests import LuxeeRequests
from src.models import Profile, Client, Distribution, Message, MailMessage
from src.utils import compare_strings_ignore_symbols, save_selenium_error, sanitize_list, sanitize_str

# ❌ REMOVED: Global BROWSER = Selenium()
# Each Luxee instance now creates its own browser for isolation


def relogin_and_retry_if_site_fail(retries: int = 3) -> callable:
    """Base decorator to relogin and retry if specified exceptions occur."""

    def decorator(func: callable) -> callable:
        def wrapper(self: "Luxee", *args, **kwargs) -> callable:
            tries = 0
            exception = None
            while tries < retries:
                try:
                    result = func(self, *args, **kwargs)
                    break
                except (
                        SeleniumLibraryException, AssertionError, WebDriverException, HTTPError, ConnectionError,
                        RequestConnectionError, NoOpenBrowser,
                        ProtocolError, InvalidSessionIdException, ReadTimeout) as e:
                    logger.error(f"Error occurred: {e}. Retrying...")
                    self.logout()
                    self.login()
                    exception = e
                    tries += 1
            else:
                raise exception
            return result

        return wrapper

    return decorator


class Luxee:
    def __init__(self, username: str, password: str):
        """Initialize the class."""
        self.username = username
        self.password = password
        self.url = "https://luxee.io/"
        # ✅ Each instance creates its OWN browser for parallel execution
        self.browser = Selenium()

        self.requests = LuxeeRequests()
        self.login()

    def login(self):
        """Login to the website."""
        logger.info("Logging in...")
        self.browser.open_available_browser(self.url, headless=CONFIG.HIDDEN_BROWSER)
        try:
            self.browser.wait_until_element_is_visible('//*[@class="log__in"]')
            self.browser.click_button('//button[@class="log__in"]')

            self.browser.wait_until_element_is_visible('//input[@id="userIdentifierId"]')
            self.browser.input_text('//input[@id="userIdentifierId"]', self.username)
            self.browser.input_text('//input[@id="passwordId"]', self.password)
            self.browser.click_button('//button[text()="Sign in"]')

            try:
                self.browser.wait_until_element_is_visible('//nav[@role="navigation"]')
            except AssertionError:
                if self.browser.is_element_visible('//p[contains(@class, "error-text form")]'):
                    error_text = self.browser.get_text('//p[contains(@class, "error-text form")]')
                    raise LuxeeLoginError(error_text)
                else:
                    raise LuxeeLoginError("Unknown error occurred during login")

            self.requests.authorize(self.browser.get_cookies(as_dict=True))
            logger.info("Logged in successfully")
            # Remove any clients-lock overlay that might block page interactions
            self._remove_lock_overlay()
        except LuxeeLoginError as e:
            self.browser.close_browser()
            raise e
        except Exception as e:
            save_selenium_error(self.browser, e)
            self.browser.close_browser()
            raise e

    def _remove_lock_overlay(self) -> None:
        """Remove the 'Users page is locked' overlay (Catch Up block) from the browser DOM.

        The lock overlay is rendered client-side by clients-lock.js when the account
        has unfinished Catch Up tasks. It covers the page with pointer-events: auto
        and z-index: 10, blocking all clicks on profile buttons.

        This method:
        - Removes #clients-lock-overlay from DOM
        - Removes 'clients-locked' class from <body>
        - Restores filter/pointer-events on .main-panel
        - Neutralizes ClientsLock.isLocked() and ChatSimpleInstance.onTaskCount()
          so the lock cannot be re-applied via socket events during this session.
        """
        try:
            self.browser.driver.execute_script("""
                // Remove overlay element
                document.querySelectorAll('#clients-lock-overlay, .clients-lock-overlay').forEach(function(el) {
                    if (el.parentNode) el.parentNode.removeChild(el);
                });

                // Remove lock class from body
                try { document.body.classList.remove('clients-locked'); } catch(e) {}

                // Restore panel styles (remove blur and pointer-events: none)
                document.querySelectorAll('.main-panel, .x_panel.main-panel').forEach(function(el) {
                    el.style.filter = 'none';
                    el.style.pointerEvents = 'auto';
                    el.style.opacity = '1';
                });

                // Neutralize ClientsLock so it cannot re-apply the lock
                if (typeof ClientsLock !== 'undefined') {
                    ClientsLock.isLocked = function() { return false; };
                    ClientsLock.render = function() {};
                }

                // Neutralize ChatSimpleInstance.onTaskCount so socket events
                // cannot re-trigger the lock render during this session
                if (typeof ChatSimpleInstance !== 'undefined') {
                    ChatSimpleInstance.onTaskCount = function() {};
                }

                // Restore scroll
                document.body.style.overflow = 'auto';
                document.documentElement.style.overflow = 'auto';
            """)
            logger.debug("Lock overlay removal attempted")
        except Exception as e:
            logger.warning(f"Could not remove lock overlay: {e}")

    def __extract_profiles(self, html_page: str) -> list[Profile]:
        soup = BeautifulSoup(html_page, "html.parser")

        profiles: list[Profile] = []
        for profile_wrapper in soup.find_all("div", {"class": "profile-tile-wrap-outside"}):
            name = profile_wrapper.find("div", {"class": "username"}).text.strip()
            location = profile_wrapper.find("div", {"class": "location"}).text.strip()
            age = profile_wrapper.find("div", {"class": "age"}).text.strip()
            uid_text = profile_wrapper.find("div", {"class": "uid"}).text.strip()
            
            # Debug log to see what we're extracting from HTML
            logger.debug(f"[HTML Extract] Profile: name='{name}', age='{age}', location='{location}', uid='{uid_text}'")
            
            try:
                uid = re.search(r"\d+", uid_text).group()
            except AttributeError:
                logger.warning(f"Could not extract UID from {uid_text} for profile '{name}'")
                continue

            # Extract image URL
            style_attr = profile_wrapper.find("a", {"class": "profile-tile-wrap__img"})["style"]
            if match := re.search(r'url\("(.*?)"\)', style_attr):
                url = match.group(1)
            else:
                url = None

            is_disabled = "Disabled" in profile_wrapper.find("div", {"class": "profile-tile-wrap__action"}).text

            profiles.append(Profile(name, age, location, uid, url, is_disabled))
        return profiles

    def __extract_profile_apps_from_settings_page(self, html_page: str) -> list[str]:
        soup = BeautifulSoup(html_page, "html.parser")

        apps = []
        div = soup.find('div', id='fakeprofilemodel-apps')
        if div:
            for label in div.find_all('label', class_='checkbox'):
                app = label.get_text(strip=True)
                if app:
                    apps.append(app)
        return apps

    @relogin_and_retry_if_site_fail()
    def get_profiles(self) -> list[Profile]:
        try:
            profiles_html = self.requests.get_profiles()
            profiles = self.__extract_profiles(profiles_html)
            for profile in profiles:
                settings_str = self.requests.get_profile_settings(profile.owner_uid)
                profile.apps = self.__extract_profile_apps_from_settings_page(settings_str)
            self._attach_profiles_limits(profiles)
            return profiles
        except Exception as e:
            save_selenium_error(self.browser, e)
            raise e

    def get_profiles_limits(
        self,
        expected_uids: set = None,
        max_clients: int = 15,
        empty_streak_limit: int = 3,
    ) -> dict:
        """Вернуть карту дневных лимитов по анкетам.

        Формат: { str(import_uid): {"chat": {max, count}, "mail": {max, count}} }

        - Использует ту же requests-сессию (контекст/куки остаются открытыми,
          БЕЗ повторного логина и закрытия браузера).
        - Итерируется по клиентам: каждый запрос available-profiles для конкретного
          клиента возвращает лимиты для подмножества анкет, поэтому идём по нескольким
          клиентам и постепенно добираем оставшиеся анкеты.
        - Ранний выход: если собраны лимиты для всех ожидаемых анкет (expected_uids),
          либо если несколько клиентов подряд не дали новых данных.
        """
        try:
            clients_html = self.requests.get_clients_list_once()
        except Exception as e:
            logger.warning(f"[Limits] Failed to load clients list: {e}")
            return {}

        clients = self.__extract_clients(clients_html)
        if not clients:
            logger.info("[Limits] No clients available to derive limits, skipping")
            return {}

        expected = set(expected_uids) if expected_uids else None
        collected = {}
        empty_streak = 0

        for client in clients[:max_clients]:
            if expected is not None and expected.issubset(collected.keys()):
                logger.info("[Limits] Collected limits for all expected profiles, stopping early")
                break

            try:
                result = self.requests.get_available_profiles_once(client.hash or str(client.uid))
                data = (result or {}).get("data", []) if isinstance(result, dict) else []
            except Exception as e:
                logger.warning(f"[Limits] Failed for client {client.uid} (non-fatal): {e}")
                continue

            found_new = False
            for item in data:
                key = str(item.get("import_uid"))
                limits = item.get("limits")
                if (
                    key
                    and key != "None"
                    and isinstance(limits, dict)
                    and limits
                    and key not in collected
                ):
                    collected[key] = limits
                    found_new = True

            if found_new:
                empty_streak = 0
                # Щадящая пауза между клиентами, чтобы не спамить luxee
                time.sleep(1.0)
            else:
                empty_streak += 1
                if empty_streak >= empty_streak_limit:
                    logger.info("[Limits] Several clients returned no new limits, stopping")
                    break

        logger.info(f"[Limits] Collected limits for {len(collected)} profiles ({len(clients)} clients scanned)")
        return collected

    def _attach_profiles_limits(self, profiles: list[Profile]) -> None:
        """Best-effort: обогащает анкеты данными о дневных лимитах.

        - Делает до 2 проходов сбора лимитов в рамках ОДНОЙ сессии/контекста
          (без повторного логина и закрытия браузера).
        - Данные, собранные на первом проходе, сохраняются и не теряются;
          на втором проходе добираются только оставшиеся анкеты.
        - Анкеты, для которых так и не нашлось данных, помечаются меткой
          {"no_information": True} в chat/mail (на фронте отображается как
          "chat: no information" / "mail: no information").

        НЕ должен ронять загрузку профилей - любые ошибки логируются и
        пропускаются (анкеты возвращаются с пустыми/без-информации лимитами).
        """
        expected_uids = {str(p.owner_uid) for p in profiles}

        # Проход 1: собираем максимально возможное количество анкет
        try:
            limits_map = self.get_profiles_limits(expected_uids=expected_uids)
        except Exception as e:
            logger.warning(f"[Limits] Failed to fetch limits (pass 1): {e}")
            limits_map = {}

        # Проход 2: добираем только оставшиеся (та же сессия, без релогина)
        missing = [p for p in profiles if not limits_map.get(str(p.owner_uid))]
        if missing:
            try:
                extra = self.get_profiles_limits(
                    expected_uids={str(m.owner_uid) for m in missing}
                )
            except Exception as e:
                logger.warning(f"[Limits] Failed to fetch limits (pass 2): {e}")
                extra = {}
            limits_map.update(extra)

        # Применяем собранные лимиты к анкетам; для оставшихся - метка "нет информации"
        for profile in profiles:
            data = limits_map.get(str(profile.owner_uid))
            if data:
                profile.limits = data
            else:
                profile.limits = {
                    "chat": {"no_information": True},
                    "mail": {"no_information": True},
                }

        logger.info(
            f"[Limits] Attached limits to {sum(1 for p in profiles if p.limits and not p.limits.get('chat', {}).get('no_information'))}/{len(profiles)} profiles"
        )

    def __extract_clients(self, html_page: str) -> list[Client]:
        soup = BeautifulSoup(html_page, "html.parser")
        clients = []
        for client_wrapper in soup.find_all("div", {"class": "profile-tile-wrap-outside"}):
            try:
                name = client_wrapper.find("div", {"class": "username"}).text.strip()
                age = client_wrapper.find("div", {"class": "age"}).text.strip()
                location = client_wrapper.find("div", {"class": "location"}).text.strip()
                uid = client_wrapper["data-key"].strip()
                
                # Извлекаем hash из кнопки отправки письма (data-hash атрибут)
                hash_value = None
                mail_btn = client_wrapper.find("a", {"class": "mail-user-start"})
                if mail_btn and mail_btn.get("data-hash"):
                    hash_value = mail_btn["data-hash"].strip()
                
                # app может отсутствовать, используем значение по умолчанию
                app_element = client_wrapper.find("span", {"class": "application-wrap"})
                app = app_element.text.strip() if app_element else "Unknown"

                clients.append(Client(name, age, location, uid, app, hash_value))
            except (AttributeError, KeyError) as e:
                logger.warning(f"Failed to extract client data: {e}")
                continue
        return clients

    def _get_clients_list(self, purchased: bool, free: bool) -> list[Client]:
        if purchased and free:
            purchased_enabled = None
        elif purchased:
            purchased_enabled = True
        elif free:
            purchased_enabled = False
        else:
            raise ValueError("At least one of 'purchased' or 'free' must be True")

        clients_html = self.requests.get_clients_list(purchased_enabled)
        return self.__extract_clients(clients_html)

    def _is_profile_available_for_user(self, client_id: int, client_hash: str, profile: Profile) -> bool:
        result = self.requests.get_available_profiles(client_id, client_hash)
        for profile_json in result["data"]:
            if profile_json["import_uid"] == profile.owner_uid:
                profile.uid = profile_json["uid"]
                return True
        else:
            return False

    def _is_user_online(self, client: Client) -> bool:
        """
        Проверяет онлайн статус пользователя в чате.
        Возвращает True если пользователь онлайн, False если офлайн.
        """
        try:
            # Проверяем наличие класса "offline" у элемента chat_title-opponent
            chat_title_element = self.browser.find_element('//div[@id="chat_title-opponent"]')
            class_attribute = chat_title_element.get_attribute("class")
            
            # Если есть класс "offline" - пользователь офлайн
            if "offline" in class_attribute:
                logger.info(f"User {client.name} (ID: {client.uid}) is OFFLINE - skipping")
                return False
            else:
                logger.info(f"User {client.name} (ID: {client.uid}) is ONLINE")
                return True
        except Exception as e:
            logger.warning(f"Could not determine online status for user {client.uid}: {e}")
            # В случае ошибки считаем что пользователь онлайн (чтобы не пропустить)
            return True

    def visit_chat(self, client: Client, profile: Profile):
        self.browser.go_to(
            f"https://luxee.io/chats/?ownerUid={profile.owner_uid}&profileUid={profile.uid}&userUid={client.uid}"
        )

        # Wait until user is loaded
        self.browser.wait_until_element_is_enabled(
            f'//div[@id="chat_title-opponent"]//*[@data-member-uid="{client.uid}"]', timeout=30
        )
        # Wait until chat messages are loaded
        try:
            self.browser.wait_until_element_is_enabled('//div[@id="message-main-wrap"]/div')
        except AssertionError:
            logger.warning("Chat messages are not loaded.")  # Maybe the case when "no messages" div is not visible

    def visit_mail_chat(self, client: Client, profile: Profile):
        self.browser.go_to(
            f"https://luxee.io/communication/mail/?ownerUid={profile.owner_uid}&userUid={client.uid}"
        )

        # Wait until user is loaded
        self.browser.wait_until_element_is_enabled(
            f'//div[@id="mail-info-container"]//li//p[strong[contains(text(), "ID")] and contains(normalize-space(.), "{client.uid}")]',
            timeout=30
        )

        # Wait until message input field is loaded
        self.browser.wait_until_element_is_enabled('//input[@id="message-title-area"]')

        # Wait until chat messages are loaded
        try:
            self.browser.wait_until_element_is_enabled('//div[@id="mailsContainer"]/ul/li', timeout=2)
        except AssertionError:
            pass  # It means no messages exist

    def _are_there_any_messages_in_chat(self) -> bool:
        # Make sure chat is loaded
        # Waiting for messages div or for div with text "No messages"
        self.browser.wait_until_element_is_enabled(
            '//div[@id="message-main-wrap"]/div[contains(@class, "messages") or @class="empty-wrap"]'
        )

        messages_count = self.browser.get_element_count(
            '//div[@id="message-main-wrap"]/div[contains(@class, "messages")]'
        )
        if messages_count > 0:
            return True
        else:
            return False

    def _are_there_any_mails(self) -> bool:
        self.browser.wait_until_element_is_enabled('//div[@id="mailsContainer"]')

        mails_count = self.browser.get_element_count('//div[@id="mailsContainer"]/ul/li')
        if mails_count > 0:
            return True
        else:
            return False

    def _type_naturally(self, locator: str, text: str):
        input_element = self.browser.find_element(locator)

        input_element.click()
        self.browser.wait_until_element_is_visible(locator)

        # Определяем тип элемента для корректной установки значения
        tag_name = input_element.tag_name.lower()
        is_input = tag_name == 'input'
        is_contenteditable = input_element.get_attribute('contenteditable') == 'true'

        # Очищаем поле перед вставкой
        if is_input:
            self.browser.driver.execute_script("arguments[0].value = '';", input_element)
        else:
            self.browser.driver.execute_script("arguments[0].innerHTML = ''; arguments[0].textContent = '';", input_element)

        # Устанавливаем текст через JS (надёжнее ActionChains для contenteditable)
        if is_input:
            self.browser.driver.execute_script("arguments[0].value = arguments[1];", input_element, text)
        else:
            self.browser.driver.execute_script("arguments[0].textContent = arguments[1];", input_element, text)

        # Триггерим событие input, чтобы сайт зарегистрировал ввод
        self.browser.driver.execute_script("""
            const el = arguments[0];
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('keyup', { bubbles: true }));
        """, input_element)

        # Небольшая пауза, чтобы браузер обработал события
        time.sleep(0.3)

    def _send_message(self, message_text: str):
        input_text_xpath = '//div[@id="type-main-wrap"]//*[@contenteditable]'
        try:
            self.browser.wait_until_element_is_visible(input_text_xpath)
        except AssertionError:
            raise UserBlockedError(
                "Input field for message is not available. Maybe user has blocked you. Cannot send messages."
            )

        # Dismiss any pending alerts before typing
        try:
            self.browser.handle_alert()
        except Exception:
            pass

        # Send message
        self._type_naturally(input_text_xpath, message_text)
        if CONFIG.SKIP_SENDING_MESSAGE:
            logger.info(f"Skip Sending message in DEV_MODE.")
            return

        # Dismiss any alerts that may have appeared during typing
        try:
            self.browser.handle_alert()
        except Exception:
            pass

        # Переопределяем window.confirm, чтобы алерт "Are you sure?" не блокировал отправку
        self.browser.driver.execute_script("window.confirm = () => true; window.alert = () => {};")

        self.browser.click_element_when_visible('//button[@id="send-button"]')

        # Wait until message is sent
        timeout = time.time() + 15
        last_message_text = ""
        while time.time() < timeout:
            messages_text_xpath = (
                '//div[@id="message-main-wrap"]/div[contains(@class, "messages")]//*[@class="chat-full-message"]'
            )
            try:
                last_message_text = self.browser.find_elements(messages_text_xpath)[-1].text
            except StaleElementReferenceException:
                continue
            if compare_strings_ignore_symbols(last_message_text, message_text):
                break
        else:
            raise TimeoutError(f"Message '{message_text}' was sent but not appeared in chat. "
                               f"The last message in chat was '{last_message_text}'")

    def send_messages(self, client: Client, messages: list[Message], retries: int = 1):
        """Отправка сообщений с возможностью повторных попыток"""
        self.browser.wait_until_element_is_enabled('//div[@id="chat_title-opponent"]')
        if self.browser.is_element_visible('//div[@id="user-block-notify"]'):
            raise UserBlockedError("User has blocked you. Cannot send messages.")

        logger.info(f"Sending messages to client '{client}'.")
        for message in messages:
            time.sleep(message.interval)
            
            # Попытки отправки с retry
            for attempt in range(retries):
                try:
                    self._send_message(message.text)
                    logger.info(f"Sent message: '{message.text}'")
                    break  # Успешно отправлено
                except Exception as e:
                    if attempt < retries - 1:
                        logger.warning(f"Failed to send message (attempt {attempt + 1}/{retries}): {e}. Retrying...")
                        time.sleep(2)
                    else:
                        logger.error(f"Failed to send message after {retries} attempts: {e}")
                        raise

    def _get_last_mail_title_and_text(self) -> tuple[str, str]:
        """Вернуть (title, text) последнего письма в mail чате.

        Читаются только спаны заголовка и текста последнего <li>. Вложения-фото
        рендерятся как <div class="message-user__files photo">, и в их классе тоже
        есть подстрока "message": позиционный поиск [-2]/[-1] по всем элементам
        contains(@class, "message") цеплял обёртки файлов и возвращал пустые
        строки для писем с фото.
        """
        last_mail_li_xpath = '(//div[@id="mailsContainer"]/ul/li)[last()]'

        def first_text(xpath: str) -> str:
            try:
                elements = self.browser.find_elements(xpath)
            except StaleElementReferenceException:
                return ""
            return elements[0].text.strip() if elements else ""

        title = first_text(f'{last_mail_li_xpath}//span[contains(@class, "mail-item-title")]')
        text = first_text(f'{last_mail_li_xpath}//span[contains(@class, "mail-item-text")]')

        if title or text:
            return title, text

        # Запасной вариант для другой разметки: прежний селектор, но без обёрток
        # вложений, чтобы последние два совпадения по-прежнему были title и text.
        try:
            elements = self.browser.find_elements(
                '//div[@id="mailsContainer"]/ul/li//*[contains(@class, "message") and '
                'not(contains(@class, "message-user__files"))]'
            )
        except StaleElementReferenceException:
            return "", ""
        if len(elements) >= 2:
            return elements[-2].text.strip(), elements[-1].text.strip()
        return "", ""

    def _describe_last_mail(self) -> str:
        """Диагностика: HTML последнего письма для текста ошибки (только при неудаче)."""
        try:
            element = self.browser.find_element('(//div[@id="mailsContainer"]/ul/li)[last()]')
            html = element.get_attribute('outerHTML') or ""
        except Exception:
            return ""
        return f" Last mail HTML: {html[:2000]}"

    def _send_mail(self, mail: MailMessage):
        input_mail_title_xpath = '//input[@id="message-title-area"]'
        input_text_xpath = '//div[@id="inputFieldContainer"]//*[@contenteditable]'
        try:
            self.browser.wait_until_element_is_visible(input_mail_title_xpath)
            self.browser.wait_until_element_is_visible(input_text_xpath)
        except AssertionError:
            raise UserBlockedError(
                "Input field for message is not available. Maybe user has blocked you. Cannot send messages."
            )

        # Дismiss any pending alerts before typing
        try:
            self.browser.handle_alert()
        except Exception:
            pass

        # Type title
        self._type_naturally(input_mail_title_xpath, mail.title)

        # Type text
        self._type_naturally(input_text_xpath, mail.text)

        # Send message
        if CONFIG.SKIP_SENDING_MESSAGE:
            logger.info(f"Skip Sending mail in DEV_MODE.")
            return

        # Дismiss any alerts that may have appeared during typing
        try:
            self.browser.handle_alert()
        except Exception:
            pass

        # Переопределяем window.confirm, чтобы алерт "Are you sure?" не блокировал отправку
        self.browser.driver.execute_script("window.confirm = () => true; window.alert = () => {};")

        self.browser.click_element_when_visible('//button[@id="send-button"]')

        # Дismiss any remaining alerts after clicking send
        try:
            self.browser.handle_alert()
        except Exception:
            pass

        try:
            self.browser.wait_until_element_is_visible('//div[@role="alert"]/div', timeout=3)
            alert_message = self.browser.get_text('//div[@role="alert"]/div')
        except AssertionError:
            alert_message = ""

        # Wait until message is sent (reduced timeout to 15s)
        timeout = time.time() + 15
        last_mail_title = ""
        last_mail_text = ""
        while time.time() < timeout:
            try:
                last_mail_title, last_mail_text = self._get_last_mail_title_and_text()
            except (StaleElementReferenceException, IndexError):
                continue
            if compare_strings_ignore_symbols(last_mail_title, mail.title) and compare_strings_ignore_symbols(
                    last_mail_text, mail.text):
                break
        else:
            if alert_message:
                raise StopDestributionError(alert_message)
            else:
                raise TimeoutError(
                    f"Mail with title '{mail.title}' and text '{mail.text}' was sent but not appeared in mail chat. "
                    f"The last mail in chat with title '{last_mail_title}' and text '{last_mail_text}'"
                    f"{self._describe_last_mail()}"
                )

    def __select_image_for_mail(self, pic_num: int):
        image_checbox_xpath = '//div[@id="communication-files"]//div[@class="thumbnail" and .//img]//input[@type="checkbox"]'
        self.browser.wait_until_element_is_visible(image_checbox_xpath)
        images = self.browser.find_elements(image_checbox_xpath)

        image = images[pic_num - 1]
        self.browser.driver.execute_script(
            "arguments[0].scrollIntoView({behavior: 'auto', block: 'center'});", image
        )

        time.sleep(1)
        self.browser.click_element_when_visible(image)
        time.sleep(1)

        self.browser.checkbox_should_be_selected(image)

    def _select_images_for_mail(self, mail: MailMessage):
        self.browser.wait_until_element_is_enabled('//button[@id="select-communication-file"]')
        self.browser.click_button('//button[@id="select-communication-file"]')
        self.browser.wait_until_element_is_visible('//div[@id="communication-files"]')
        time.sleep(5)

        for pic_num in mail.pictures_number:
            self.__select_image_for_mail(pic_num)

        self.browser.click_button("//button[text()='Attach files']")
        logger.info(f"Selected images: {', '.join(map(str, mail.pictures_number))}")

    def send_mail(self, client: Client, mail: MailMessage):
        self.browser.wait_until_element_is_enabled('//div[@id="inputFieldContainer"]')
        if self.browser.is_element_visible('//div[@id="user-block-notify"]'):
            raise UserBlockedError("User has blocked you. Cannot send messages.")

        logger.info(f"Sending mail to client '{client}'.")

        if mail.pictures_number:
            self._select_images_for_mail(mail)
            time.sleep(len(mail.pictures_number) * 3)  # Wait for the images to be selected

        self._send_mail(mail)
        logger.info(f"Sent message with title: '{mail.title}'")

    def logout(self):
        """Logout from the website."""
        try:
            self.browser.click_element_when_visible('//a[contains(@class, "user-profile")]')
            self.browser.click_element_when_visible('//a[contains(@href, "logout")]')
            self.browser.handle_alert()
            logger.info("Logged out successfully")
        except Exception as e:
            logger.error(f"Failed to logout: {e}")
        try:
            self.browser.close_browser()
        except Exception as e:
            logger.error(f"Failed to close browser: {e}")

    def _create_clients_from_ids(self, user_ids: list[int]) -> list[Client]:
        """Создает список клиентов из списка ID"""
        clients = []
        for user_id in user_ids:
            # Создаем "пустого" клиента только с ID
            client = Client(
                name=f"User_{user_id}",
                age="?",
                location="?",
                uid=str(user_id),
                app="?"
            )
            clients.append(client)
        return clients

    def filter_clients(self, distribution: Distribution) -> list[Client]:
        # Если указаны конкретные пользователи - используем их
        if distribution.specific_users:
            logger.info(f"Using specific users list: {distribution.specific_users}")
            
            # ВАЖНО: Нужно получить токен для API, даже если не используем список клиентов
            # Делаем запрос к clients/list чтобы извлечь токен для available-profiles API
            logger.info("Fetching token for API requests...")
            time.sleep(10)  # Wait for 10 seconds to avoid being blocked by the server
            self._get_clients_list(purchased=True, free=True)  # Получаем токен (запрашиваем всех клиентов)
            
            clients_full = self._create_clients_from_ids(distribution.specific_users)
            logger.info(f"Created {len(clients_full)} clients from specific IDs.")
        else:
            logger.info("Updating clients list.")
            time.sleep(10)  # Wait for 10 seconds to avoid being blocked by the server

            clients_full = self._get_clients_list(purchased=distribution.purchased, free=distribution.free)
            logger.info(f"Found {len(clients_full)} clients by filters.")

            # Фильтруем по apps ТОЛЬКО если список не пустой
            if distribution.apps:
                clients_full = [client for client in clients_full if
                                sanitize_str(client.app) in sanitize_list(distribution.apps)]
                logger.info(f"Filtered {len(clients_full)} clients by apps: {', '.join(distribution.apps)}")
            else:
                logger.info(f"No apps filter applied (apps list is empty), keeping all {len(clients_full)} clients.")

        clients = [client for client in clients_full if client.uid not in distribution.processed_clients]
        if len(clients_full) != len(clients):
            logger.info(f"Filtered out {len(clients_full) - len(clients)} clients that were already processed.")

        return clients

    def _get_last_messages(self, profile_uid: int, messages_count: int) -> list[str]:
        messages_texts_xpath = f'//div[@id="message-main-wrap"]/div[contains(@class, "messages") and @data-member-uid="{profile_uid}"]//*[@class="chat-full-message"]'
        return [e.text for e in self.browser.find_elements(messages_texts_xpath)[-messages_count:]]

    def _get_last_mails(self, mails_count: int) -> list[str]:
        messages_texts_xpath = f'//div[@id="mailsContainer"]/ul/li//*[@class="message"]'
        return [e.text for e in self.browser.find_elements(messages_texts_xpath)[-mails_count * 2:]]

    def _check_if_messages_was_sent_recently(self, distribution: Distribution) -> bool:
        last_messages = self._get_last_messages(distribution.profile.uid, len(distribution.messages))
        for message in distribution.messages:
            if all(compare_strings_ignore_symbols(message.text, last_message) for last_message in last_messages):
                return True
        return False

    def _check_if_mail_was_sent_recently(self, distribution: Distribution) -> bool:
        last_mails_and_titles = self._get_last_mails(10)

        for mail_or_title_text in last_mails_and_titles:
            if compare_strings_ignore_symbols(distribution.mail_message.text, mail_or_title_text):
                return True
        return False

    # -------------------- Catch Up waiting helpers --------------------

    CATCH_UP_CHECK_INTERVAL_SECONDS = 15  # Как часто проверять очистку Catch Up

    def _check_catch_up_count(self, distribution: Distribution = None) -> int:
        """
        Проверить количество чатов в Catch Up на текущей странице БЕЗ открытия оверлея.
        Перед проверкой сверяемся с сохранённым URL чата — если мы не на той странице,
        возвращаемся по сохранённой ссылке.

        Возвращает 0 при любой ошибке (чтобы не блокировать рассылку).
        """
        try:
            # Сверяемся с сохранённым URL чата, если есть что сравнивать
            if distribution and distribution.current_chat_url:
                try:
                    current_url = self.browser.get_location()
                    if current_url != distribution.current_chat_url:
                        logger.info(
                            f"[Catch Up] Не на странице чата ({current_url}), "
                            f"возвращаемся на {distribution.current_chat_url}"
                        )
                        self.browser.go_to(distribution.current_chat_url)
                        self.browser.wait_until_element_is_visible(
                            '//div[@id="chat_title-opponent"]', timeout=10
                        )
                except Exception as nav_e:
                    logger.warning(f"[Catch Up] Не удалось сверяться с URL чата: {nav_e}")

            badge = self.browser.find_element(
                '//div[@id="profile-catchup"]//*[contains(@class, "profiles_new-messages")]'
            )
            text = (badge.text or "").strip()
            count = int(re.sub(r"\D", "", text)) if text else 0
            logger.info(f"[Catch Up] Count: {count}")
            return count
        except Exception as e:
            logger.warning(f"[Catch Up] Could not read count: {e}")
            return 0

    def _wait_for_catch_up_empty(
        self,
        distribution: Distribution,
        should_stop_callback=None,
        status_updater=None,
    ) -> None:
        """
        Ждать пока Catch Up не очистится (count == 0).
        Наклонённое время добавляется в distribution.catch_up_wait_seconds_total
        для паузы таймера max_time_minutes.
        """
        # Устанавливаем sub_status = catch_up_waiting перед началом ожидания
        if status_updater:
            status_updater(sub_status='catch_up_waiting')

        wait_start = time.time()
        check_interval = self.CATCH_UP_CHECK_INTERVAL_SECONDS
        # Спим короткими интервалами, чтобы своевременно реагировать на стоп-запрос
        sleep_step = 1.0

        while True:
            # Прервать ожидание если рассылку остановили
            if should_stop_callback and should_stop_callback():
                logger.info("[Catch Up] Waiting interrupted by stop request")
                break

            count = self._check_catch_up_count(distribution)
            if count == 0:
                logger.info("[Catch Up] Empty — proceeding with distribution")
                break

            logger.info(f"[Catch Up] Not empty ({count}), waiting {check_interval}s before next check...")
            # Спим небольшими порциями с проверкой стопа между ними
            slept = 0.0
            while slept < check_interval:
                if should_stop_callback and should_stop_callback():
                    logger.info("[Catch Up] Waiting interrupted by stop request during sleep")
                    break
                time.sleep(min(sleep_step, check_interval - slept))
                slept += sleep_step
            if should_stop_callback and should_stop_callback():
                break

        # Сбрасываем sub_status после выхода из ожидания
        if status_updater:
            status_updater(sub_status=None)

        distribution.catch_up_wait_seconds_total += time.time() - wait_start
        logger.info(f"[Catch Up] Waiting ended, total wait time: {distribution.catch_up_wait_seconds_total:.1f}s")

    @relogin_and_retry_if_site_fail()
    def start_distribution(self, distribution: Distribution, should_stop_callback=None, status_updater=None):
        """Starts the distribution process."""
        start_time = time.time()

        # Ensure the clients page lock overlay is removed before starting distribution
        self._remove_lock_overlay()

        # Флаг остановки для прерывания всего цикла while
        stop_requested = False

        while distribution.sent_messages_count < distribution.limit:
            # Check if we should stop
            if should_stop_callback and should_stop_callback():
                logger.info("Distribution stopped by external request")
                stop_requested = True
                break
                
            if distribution.max_time_minutes > 0:
                elapsed_time = (time.time() - start_time - distribution.catch_up_wait_seconds_total) / 60
                if elapsed_time >= distribution.max_time_minutes:
                    logger.info(f"Time limit reached ({distribution.max_time_minutes} minutes). "
                                f"Stopping distribution!")
                    stop_requested = True
                    break
            try:
                clients = self.filter_clients(distribution)

                logger.info(f"Searching for available clients for '{distribution.profile.name}' profile.")

                sent_messages_on_page = 0

                for client in clients:
                    # Проверяем остановку перед началом обработки клиента
                    if should_stop_callback and should_stop_callback():
                        logger.info("Distribution stopped by external request before client processing")
                        stop_requested = True
                        break

                    if sent_messages_on_page >= distribution.filter_update_limit:
                        break

                    distribution.processed_clients.append(client.uid)

                    # Для конкретных пользователей пытаемся отправить 3 раза
                    retry_attempts = 3 if distribution.specific_users else 1
                    
                    # Попытки отправки с retry
                    message_sent = False
                    for attempt in range(retry_attempts):
                        try:
                            available = self._is_profile_available_for_user(client.uid, client.hash, distribution.profile)
                            time.sleep(2)  # Wait for 1.5 seconds to avoid being blocked by the server

                            if not available:
                                distribution.skipped_clients += 1
                                logger.info(f"Profile '{distribution.profile}' is not available for client '{client}'")
                                break

                            if client.uid in distribution.exclude:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because it is in EXCLUDE list.")
                                break

                            logger.info(f"Visiting chat with client '{client}'.")
                            self.visit_chat(client, distribution.profile)
                            # Сохраняем URL текущего чата для сверки перед проверкой Catch Up
                            try:
                                distribution.current_chat_url = self.browser.get_location()
                            except Exception:
                                distribution.current_chat_url = None

                            # Проверка онлайн статуса ТОЛЬКО для конкретных пользователей
                            if distribution.specific_users:
                                if not self._is_user_online(client):
                                    distribution.skipped_clients += 1
                                    logger.info(f"Skip client {client} because user is OFFLINE.")
                                    break

                            any_messages_in_chat = self._are_there_any_messages_in_chat()
                            if distribution.only_empty_chat and any_messages_in_chat:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because chat is not empty.")
                                break
                            if distribution.only_not_empty_chat and not any_messages_in_chat:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because chat is empty.")
                                break

                            if any_messages_in_chat:
                                if self._check_if_messages_was_sent_recently(distribution):
                                    distribution.skipped_clients += 1
                                    logger.info(f"Skip client {client} because this messages was already sent recently.")
                                    break

                            # Catch Up waiting: ждём очистки перед отправкой, если фильтр требует
                            if distribution.catch_up_wait_enabled:
                                should_wait = False
                                if distribution.only_empty_chat:
                                    # Все чаты пустые по фильтру — всегда ждём
                                    should_wait = True
                                elif not any_messages_in_chat:
                                    # Фильтр "всем": ждём только если пользователь не писал нам
                                    should_wait = True

                                if should_wait:
                                    self._wait_for_catch_up_empty(
                                        distribution,
                                        should_stop_callback,
                                        status_updater,
                                    )
                                    # Если остановка запрошена во время ожидания Catch Up — выходим
                                    if should_stop_callback and should_stop_callback():
                                        logger.info("[Catch Up] Breaking client loop after stop during wait")
                                        stop_requested = True
                                        break

                            # Проверяем остановку перед отправкой сообщения — всегда, независимо от фильтра
                            if should_stop_callback and should_stop_callback():
                                logger.info("Distribution stopped by external request before send_messages")
                                stop_requested = True
                                break

                            self.send_messages(client, distribution.messages, retries=1)
                            message_sent = True
                            break  # Успешно отправлено
                            
                        except Exception as e:
                            if attempt < retry_attempts - 1:
                                logger.warning(f"Failed to send to client {client} (attempt {attempt + 1}/{retry_attempts}): {e}. Retrying...")
                                time.sleep(3)
                            else:
                                logger.error(f"Failed to send to client {client} after {retry_attempts} attempts: {e}. Skipping...")
                                distribution.skipped_clients += 1
                                break
                        
                    # Если стоп запрошен во время обработки клиента — выходим из цикла клиентов
                    if stop_requested:
                        break

                    if message_sent:
                        sent_messages_on_page += 1
                        distribution.sent_messages_count += 1
                        
                        # Call status_updater for real-time updates
                        if status_updater:
                            status_updater(
                                sent=distribution.sent_messages_count,
                                skipped=distribution.skipped_clients,
                                client=str(client.uid)
                            )

                        if distribution.sent_messages_count >= distribution.limit:
                            raise CompleteDestributionError("Limit reached")
                        else:
                            sleep_seconds = random.randint(10, 30)
                            logger.info(f"Waiting for {sleep_seconds} seconds before send to next client.")
                            time.sleep(sleep_seconds)
            except CompleteDestributionError:
                logger.info("Distribution completed")
                break

            # Если стоп запрошен во время обработки клиентов — выходим из цикла while
            if stop_requested:
                break

    @relogin_and_retry_if_site_fail()
    def start_mail_distribution(self, distribution: Distribution, should_stop_callback=None, status_updater=None):
        """Starts the distribution process."""
        start_time = time.time()

        # Ensure the clients page lock overlay is removed before starting distribution
        self._remove_lock_overlay()

        while distribution.sent_messages_count < distribution.limit:
            # Check if we should stop
            if should_stop_callback and should_stop_callback():
                logger.info("Distribution stopped by external request")
                break
                
            if distribution.max_time_minutes > 0:
                elapsed_time = (time.time() - start_time) / 60
                if elapsed_time >= distribution.max_time_minutes:
                    logger.info(f"Time limit reached ({distribution.max_time_minutes} minutes). "
                                f"Stopping distribution!")
                    break
            try:
                clients = self.filter_clients(distribution)

                logger.info(f"Searching for available clients for '{distribution.profile.name}' profile.")

                sent_messages_on_page = 0

                for client in clients:
                    if sent_messages_on_page >= distribution.filter_update_limit:
                        break

                    distribution.processed_clients.append(client.uid)

                    # Для конкретных пользователей пытаемся отправить 3 раза
                    retry_attempts = 3 if distribution.specific_users else 1
                    
                    # Попытки отправки с retry
                    message_sent = False
                    for attempt in range(retry_attempts):
                        try:
                            available = self._is_profile_available_for_user(client.uid, client.hash, distribution.profile)
                            time.sleep(2)  # Wait for 1.5 seconds to avoid being blocked by the server

                            if not available:
                                distribution.skipped_clients += 1
                                logger.info(f"Profile '{distribution.profile}' is not available for client '{client}'")
                                break

                            if client.uid in distribution.exclude:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because it is in EXCLUDE list.")
                                break

                            logger.info(f"Visiting mails chat with client '{client}'.")
                            self.visit_mail_chat(client, distribution.profile)

                            # Проверка онлайн статуса ТОЛЬКО для конкретных пользователей
                            # Примечание: для mail чата нет онлайн индикатора, поэтому проверяем через обычный чат
                            if distribution.specific_users:
                                # Временно переходим в чат для проверки онлайн статуса
                                logger.info(f"Checking online status for client '{client}'...")
                                self.visit_chat(client, distribution.profile)
                                if not self._is_user_online(client):
                                    distribution.skipped_clients += 1
                                    logger.info(f"Skip client {client} because user is OFFLINE.")
                                    break
                                # Возвращаемся обратно в mail чат
                                logger.info(f"User is online, returning to mail chat...")
                                self.visit_mail_chat(client, distribution.profile)

                            any_messages_in_chat = self._are_there_any_mails()
                            if distribution.only_empty_chat and any_messages_in_chat:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because mails chat is not empty.")
                                break
                            if distribution.only_not_empty_chat and not any_messages_in_chat:
                                distribution.skipped_clients += 1
                                logger.info(f"Skip client {client} because mails chat is empty.")
                                break

                            if any_messages_in_chat:
                                if self._check_if_mail_was_sent_recently(distribution):
                                    distribution.skipped_clients += 1
                                    logger.info(f"Skip client {client} because this messages was already sent recently.")
                                    break

                            self.send_mail(client, distribution.mail_message)
                            message_sent = True
                            break  # Успешно отправлено
                            
                        except Exception as e:
                            if attempt < retry_attempts - 1:
                                logger.warning(f"Failed to send mail to client {client} (attempt {attempt + 1}/{retry_attempts}): {e}. Retrying...")
                                time.sleep(3)
                            else:
                                logger.error(f"Failed to send mail to client {client} after {retry_attempts} attempts: {e}. Skipping...")
                                distribution.skipped_clients += 1
                                break
                    
                    if message_sent:
                        sent_messages_on_page += 1
                        distribution.sent_messages_count += 1
                        
                        # Call status_updater for real-time updates
                        if status_updater:
                            status_updater(
                                sent=distribution.sent_messages_count,
                                skipped=distribution.skipped_clients,
                                client=str(client.uid)
                            )

                        if distribution.sent_messages_count >= distribution.limit:
                            raise CompleteDestributionError("Limit reached")
                        else:
                            sleep_seconds = random.randint(10, 30)
                            logger.info(f"Waiting for {sleep_seconds} seconds before send to next client.")
                            time.sleep(sleep_seconds)

            except CompleteDestributionError:
                logger.info("Distribution completed")
                break
