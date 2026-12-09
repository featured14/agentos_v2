#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <stdio.h>

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 3) return 1;
    NSString *op = @(argv[1]);
    NSString *service = @(argv[2]);
    NSDictionary *query = @{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: service,
      (__bridge id)kSecAttrAccount: @"AgentOS v2 runtime"
    };
    OSStatus status;
    if ([op isEqualToString:@"read"]) {
      NSMutableDictionary *lookup = [query mutableCopy];
      lookup[(__bridge id)kSecReturnData] = @YES;
      CFTypeRef result = NULL;
      status = SecItemCopyMatching((__bridge CFDictionaryRef)lookup, &result);
      if (status == errSecSuccess) {
        NSData *data = CFBridgingRelease(result);
        return fwrite(data.bytes, 1, data.length, stdout) == data.length ? 0 : 1;
      }
    } else if ([op isEqualToString:@"write"]) {
      NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
      if (data.length == 0 || data.length > 4096) return 1;
      NSDictionary *value = @{(__bridge id)kSecValueData: data};
      status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)value);
      if (status == errSecItemNotFound) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:value];
        status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
      }
    } else if ([op isEqualToString:@"delete"]) {
      status = SecItemDelete((__bridge CFDictionaryRef)query);
      if (status == errSecItemNotFound) return 0;
    } else return 1;
    return status == errSecSuccess ? 0 : status == errSecItemNotFound ? 2 : 1;
  }
}
